package herdr

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

var runningPattern = regexp.MustCompile(`(?m)^status:\s*running$`)

// Text runs a herdr subcommand and returns stdout.
func (client *Client) Text(ctx context.Context, args ...string) (string, error) {
	raw, err := client.run(ctx, args...)
	return string(raw), err
}

// Version reports `herdr --version`, or "" when it cannot be read.
func (client *Client) Version(ctx context.Context) string {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, client.Executable, "--version").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

// RunningSocket returns the socket path of a live herdr server, or "" when none answers.
func (client *Client) RunningSocket(ctx context.Context) string {
	stdout, err := client.Text(ctx, "status", "server")
	if err != nil || !runningPattern.MatchString(stdout) {
		return ""
	}
	match := socketPattern.FindStringSubmatch(stdout)
	if match == nil {
		return ""
	}
	return strings.TrimSpace(match[1])
}

// StartServer spawns the herdr daemon if one is not already running, returning "running"
// or "spawned". Nothing in the cube ever started the daemon before the AgentCore path — the
// gateway only ever talked to a socket someone else opened.
//
// onExit fires if the spawned process dies, which is immediate where a health poll is up to
// its whole period late.
func (client *Client) StartServer(ctx context.Context, socketPath, home, logPath string, onExit func(string)) (string, error) {
	if client.RunningSocket(ctx) != "" {
		return "running", nil
	}

	if err := os.MkdirAll(filepath.Dir(socketPath), 0o755); err != nil {
		return "", err
	}
	// herdr reads anything already at the socket path as proof a server is running and
	// exits without ever binding ("error: herdr server is already running"), so a socket
	// left by a stopped server — or a symlink baked into an image — has to go. Nothing is
	// created here in its place.
	if err := os.Remove(socketPath); err != nil && !os.IsNotExist(err) {
		return "", err
	}

	if err := os.MkdirAll(filepath.Dir(logPath), 0o755); err != nil {
		return "", err
	}
	logFile, err := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return "", err
	}
	defer logFile.Close()

	command := exec.Command(client.Executable, "--session", "default", "server")
	command.Stdout = logFile
	command.Stderr = logFile
	command.Env = append(environWithout("HOME", "HERDR_SOCKET_PATH"), "HOME="+home)
	// Detached so it outlives the gateway, exactly as the JS spawn({detached:true}) did.
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := command.Start(); err != nil {
		return "", err
	}

	client.mu.Lock()
	client.serverCmd = command
	client.mu.Unlock()

	go func() {
		state, _ := command.Process.Wait()
		client.mu.Lock()
		// A deliberate stop clears the handle first, so it does not read as a death.
		current := client.serverCmd
		if current == command {
			client.serverCmd = nil
		}
		client.mu.Unlock()
		if current == command && onExit != nil {
			onExit(exitDescription(state))
		}
	}()
	return "spawned", nil
}

func exitDescription(state *os.ProcessState) string {
	if state == nil {
		return "unknown"
	}
	return fmt.Sprint(state.ExitCode())
}

// ServerPID reports the supervised daemon's pid, or 0.
func (client *Client) ServerPID() int {
	client.mu.Lock()
	defer client.mu.Unlock()
	if client.serverCmd == nil || client.serverCmd.Process == nil {
		return 0
	}
	return client.serverCmd.Process.Pid
}

// StopServer asks the daemon to stop and waits for the socket to go quiet.
func (client *Client) StopServer(ctx context.Context, socketPath string, timeout time.Duration) error {
	client.mu.Lock()
	client.serverCmd = nil
	client.mu.Unlock()

	if client.RunningSocket(ctx) != "" {
		if _, err := client.Text(ctx, "server", "stop"); err != nil {
			return fmt.Errorf("herdr server stop failed: %w", err)
		}
	}
	deadline := time.Now().Add(timeout)
	for client.RunningSocket(ctx) != "" {
		if time.Now().After(deadline) {
			return fmt.Errorf("herdr server did not stop")
		}
		time.Sleep(250 * time.Millisecond)
	}
	return os.Remove(socketPath)
}

// WaitForServer blocks until the daemon reports running, returning the socket it bound.
// The path herdr reports is the only authority on where it bound; anything else the
// gateway believes is a guess.
func (client *Client) WaitForServer(ctx context.Context, timeout time.Duration) (string, error) {
	deadline := time.Now().Add(timeout)
	for {
		if socket := client.RunningSocket(ctx); socket != "" {
			return socket, nil
		}
		if time.Now().After(deadline) {
			return "", fmt.Errorf("herdr server did not report running within %s", timeout)
		}
		time.Sleep(250 * time.Millisecond)
	}
}

// WidenSocket makes the herdr sockets reachable by a platform-spawned shell.
//
// herdr creates herdr.sock and herdr-client.sock 0600 explicitly — no umask can widen them
// — and connect(2) needs write permission on the socket file. The uid AgentCore hands a
// platform-spawned shell is undocumented, so without this every face waits out the whole
// bootstrap and then dies with EACCES on the last line of cube-face. The isolation boundary
// is the microVM, not this file mode.
func WidenSocket(socketPath string, log func(string)) map[string]string {
	directory := filepath.Dir(socketPath)
	modes := map[string]string{}
	if err := os.Chmod(directory, 0o777); err != nil {
		log(fmt.Sprintf("could not widen the herdr socket permissions: %v", err))
		return modes
	}
	entries, err := os.ReadDir(directory)
	if err != nil {
		log(fmt.Sprintf("could not widen the herdr socket permissions: %v", err))
		return modes
	}
	// Per entry, because herdr unlinks and recreates these sockets while the walk is in
	// progress: one ENOENT must not stop the pass before it reaches a socket that is still
	// there and still 0600.
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".sock") {
			continue
		}
		if err := os.Chmod(filepath.Join(directory, entry.Name()), 0o666); err != nil {
			if !os.IsNotExist(err) {
				log(fmt.Sprintf("could not widen %s: %v", entry.Name(), err))
			}
			continue
		}
		modes[entry.Name()] = "0666"
	}
	return modes
}

// InstallIntegration registers a herdr agent hook by absolute path against the live home,
// so it has to run on every boot rather than once at image build time.
func (client *Client) InstallIntegration(ctx context.Context, name string) (string, error) {
	out, err := client.Text(ctx, "integration", "install", name)
	if err != nil {
		return "", err
	}
	trimmed := strings.TrimSpace(out)
	if len(trimmed) > 400 {
		trimmed = trimmed[:400]
	}
	return trimmed, nil
}

// Snapshot returns the raw `api snapshot` envelope bytes.
func (client *Client) Snapshot(ctx context.Context) ([]byte, error) {
	return client.run(ctx, "api", "snapshot")
}

// PaneScope resolves every cube pane from the snapshot a state array already carries, so a
// caller holding N rendered faces can reach the hidden ones without a second snapshot.
func PaneScope(state []Face, workspaceLabel string) []string {
	if len(state) == 0 {
		return nil
	}
	raw, err := jsonBytes(state[0].Snapshot)
	if err != nil {
		return fallbackPaneIDs(state)
	}
	var envelope Envelope
	if err := unmarshal(raw, &envelope); err != nil {
		return fallbackPaneIDs(state)
	}
	ids, err := PaneIDs(&envelope, workspaceLabel)
	if err != nil {
		return fallbackPaneIDs(state)
	}
	return ids
}

func fallbackPaneIDs(state []Face) []string {
	ids := make([]string, len(state))
	for index, face := range state {
		ids[index] = face.PaneID
	}
	return ids
}

func environWithout(keys ...string) []string {
	drop := map[string]bool{}
	for _, key := range keys {
		drop[key] = true
	}
	var env []string
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		if !drop[name] {
			env = append(env, entry)
		}
	}
	return env
}
