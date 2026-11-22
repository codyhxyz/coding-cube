// Command coding-cube-agentcore is the container entrypoint: the Go port of
// `node src/server/agentcore.js`.
//
// It is not the same program as `coding-cube`. On AgentCore the gateway is a component
// rather than the process — this binary owns the platform contract (/ping, /invocations,
// /internal/face/N), the herdr daemon's lifecycle, session storage on the EFS mount, and
// the supervision loop, and mounts the terminal gateway inside itself.
package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/codyhxyz/coding-cube/go/internal/agentcore"
	"github.com/codyhxyz/coding-cube/go/internal/gateway"
	"github.com/codyhxyz/coding-cube/go/internal/herdr"
	"github.com/codyhxyz/coding-cube/go/internal/originauth"
	"github.com/codyhxyz/coding-cube/go/internal/shell"
	"github.com/codyhxyz/coding-cube/go/internal/terminal"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "coding-cube agentcore gateway failed to start: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	log := func(line string) { fmt.Fprintln(os.Stderr, line) }

	home := orDefault(os.Getenv("HOME"), "/home/cube")
	herdrExecutable := os.Getenv("CODING_CUBE_HERDR")
	if herdrExecutable == "" || herdrExecutable == "0" {
		herdrExecutable = "/usr/local/bin/herdr"
	}
	workspace := orDefault(os.Getenv("CODING_CUBE_WORKSPACE"), herdr.DefaultWorkspace)
	host := orDefault(os.Getenv("HOST"), "0.0.0.0")
	port := 8080
	if raw := os.Getenv("PORT"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil {
			return fmt.Errorf("PORT: %w", err)
		}
		port = parsed
	}

	// The tracker is created by the runtime, but the grid needs its hooks at construction,
	// so the closures read through a pointer the runtime fills in.
	var runtime *agentcore.Runtime
	grid, err := terminal.NewGrid(terminal.Options{
		Cwd:       home,
		Shell:     shell.Choose(orDefault(os.Getenv("CODING_CUBE_SHELL"), os.Getenv("SHELL"))),
		Herdr:     herdrExecutable,
		Workspace: workspace,
		// Port 8080 has to be open before anything talks to a herdr server the bootstrap
		// has not started yet, or AgentCore never sees a /ping and kills the microVM.
		NoProvision: true,
		OnOutput: func() {
			if runtime != nil {
				runtime.Busy().NoteShellOutput()
			}
		},
		OnSessionExit: func() {
			if runtime != nil {
				runtime.NoteSessionExit()
			}
		},
	})
	if err != nil {
		return err
	}

	runtime, err = agentcore.New(agentcore.Options{
		Home:            home,
		Mount:           orDefault(os.Getenv("CODING_CUBE_MOUNT"), "/mnt/workspace"),
		MountTimeout:    envDuration("CODING_CUBE_MOUNT_TIMEOUT_MS", 30*time.Second),
		Workspace:       workspace,
		WorkdirOverride: os.Getenv("CODING_CUBE_WORKDIR"),
		HerdrExecutable: herdrExecutable,
		ImageDigest:     os.Getenv("CODING_CUBE_IMAGE_DIGEST"),
		AllowEphemeral:  os.Getenv("CODING_CUBE_ALLOW_EPHEMERAL") == "1",
		Spike:           os.Getenv("CODING_CUBE_SPIKE") == "1",
		HealthInterval:  envDuration("CODING_CUBE_HEALTH_MS", 10*time.Second),
		SweepInterval:   envDuration("CODING_CUBE_SWEEP_MS", 15*time.Second),
		MountWatch:      envDuration("CODING_CUBE_MOUNT_WATCH_MS", 5*time.Second),
		Grid:            grid,
		Log:             log,
	})
	if err != nil {
		return err
	}

	server := &gateway.Server{
		WebOrigin: os.Getenv("CODING_CUBE_WEB_ORIGIN"),
		// Deliberately no pairing code. The local path mints a file-backed one when the
		// env var is empty, and the auth rules short-circuit on a missing token. AgentCore
		// already authenticated whoever reached this port, and every proxied request looks
		// remote, so a second credential would only lock the platform out of its own
		// container.
		Token:       "",
		Exposure:    &originauth.Exposure{},
		GatewayOnly: true,
		Grid:        grid,
		AgentCore:   runtime,
	}

	listener, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	if err != nil {
		return err
	}
	httpServer := &http.Server{Handler: server}
	go func() {
		if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log(fmt.Sprintf("listener stopped: %v", err))
		}
	}()
	fmt.Printf("coding-cube agentcore gateway is listening at http://%s:%d/\n", host, port)

	runtime.Start()

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	<-ctx.Done()

	runtime.Shutdown()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return httpServer.Shutdown(shutdownCtx)
}

// envDuration reads a millisecond-valued environment variable, matching the JS spellings.
func envDuration(name string, fallback time.Duration) time.Duration {
	raw := os.Getenv(name)
	if raw == "" {
		return fallback
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms < 0 {
		return fallback
	}
	return time.Duration(ms) * time.Millisecond
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
