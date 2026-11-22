package agentcore

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"

	"github.com/codyhxyz/coding-cube/go/internal/busy"
	"github.com/codyhxyz/coding-cube/go/internal/facecount"
	"github.com/codyhxyz/coding-cube/go/internal/shell"
)

func jsonMarshal(value any) ([]byte, error) { return json.Marshal(value) }

func jsonUnmarshal(raw []byte, into any) error { return json.Unmarshal(raw, into) }

// Ping is the AgentCore health contract.
func (r *Runtime) Ping() busy.Status { return r.busy.Status() }

type invokeBody struct {
	Op      string   `json:"op"`
	Faces   *float64 `json:"faces"`
	Seconds *float64 `json:"seconds"`
	Cmd     string   `json:"cmd"`
}

// Invoke is the /invocations contract.
//
// An absent or unrecognised op is treated as `state`, because the platform may probe this
// route with a body shape of its own.
func (r *Runtime) Invoke(raw []byte) (any, error) {
	var body invokeBody
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &body); err != nil {
			body = invokeBody{}
		}
	}
	op := body.Op
	if op == "" {
		op = "state"
	}

	r.busy.BeginInvocation()
	defer r.busy.EndInvocation()

	switch op {
	case "snapshot":
		envelope, err := r.snapshot()
		if err != nil {
			return nil, err
		}
		return json.RawMessage(envelope), nil
	case "probe":
		return r.probe(), nil
	case "hold":
		seconds := 60.0
		if body.Seconds != nil {
			seconds = *body.Seconds
		}
		return map[string]any{
			"op": op, "seconds": seconds,
			"holdUntil": r.busy.Hold(seconds).UnixMilli(),
			"ping":      r.busy.Status(),
		}, nil
	case "exec":
		return r.runExec(body.Cmd), nil
	default:
		// The face count rides on the state call because that is the call every wake makes
		// anyway: one /invocations both materialises the mount and settles the shape.
		return r.stateResponse(op, body.Faces), nil
	}
}

func (r *Runtime) stateResponse(op string, requestedFaces *float64) map[string]any {
	r.mu.Lock()
	current := r.faceCount
	r.mu.Unlock()

	// Out of range is clamped and reported, never a failure: an old client asking for
	// twelve gets ten faces and a flag saying so, rather than no workspace at all.
	request := facecount.Clamp(0, false, current)
	if requestedFaces != nil {
		request = facecount.Clamp(int(*requestedFaces), true, current)
	}

	var failure error
	// Settled before the boot when there is one to do, so a cold start creates the right
	// number of tabs in a single pass rather than six and then four more.
	if r.currentState() != "ready" {
		r.mu.Lock()
		r.faceCount = request.Faces
		r.mu.Unlock()
	}
	if err := r.Bootstrap(); err != nil {
		failure = err
	} else if err := r.applyFaceCount(request.Faces); err != nil {
		failure = err
	}

	r.mu.Lock()
	state, phase := r.state, r.phase
	faceCount := r.faceCount
	phases := append([]phaseRecord(nil), r.phases...)
	faces := append([]faceRecord(nil), r.faces...)
	healing := r.healing
	workdir := r.workdir
	persistence := r.persistence
	adoptions := r.mountAdoption
	watching := r.mountWatching
	lastMountAt := r.lastMountAt
	herdrVersion := r.herdrVersion
	herdrSocket := r.herdrSocket
	socketModes := r.socketModes
	integrations := append([]integration(nil), r.integrations...)
	bootMs := r.bootMs
	bootStartedAt := r.bootStartedAt
	r.mu.Unlock()

	elapsed := bootMs
	if state != "ready" {
		elapsed = time.Since(bootStartedAt).Milliseconds()
	}

	r.pendingMu.Lock()
	pending := make([]string, 0, len(r.pending))
	for reason := range r.pending {
		pending = append(pending, reason)
	}
	r.pendingMu.Unlock()

	r.reconcileMu.Lock()
	backoff := r.backoff.Milliseconds()
	running := r.reconciling
	r.reconcileMu.Unlock()

	report := r.store.Report()
	response := map[string]any{
		"op":             op,
		"state":          state,
		"phase":          phase,
		"error":          errorString(failure),
		"faceCount":      faceCount,
		"facesRequested": requestedOrNil(request),
		"facesClamped":   request.Clamped,
		"faceLimits":     map[string]int{"min": facecount.Min, "max": facecount.Max, "default": facecount.Default},
		"elapsedMs":      elapsed,
		"phases":         phases,
		"mode":           report.Mode,
		"mount":          report.Mount,
		"boot":           report.Boot,
		"links":          report.Links,
		"work":           report.Work,
		"persistence": map[string]any{
			"mode":             persistence,
			"durable":          report.Mode == "session",
			"allowEphemeral":   r.opts.AllowEphemeral,
			"watchingForMount": watching,
			"adoptions":        adoptions,
			"lastMountCheckAt": millisOrNil(lastMountAt),
			"workdir":          workdir,
		},
		"herdr": map[string]any{
			"executable":    r.herdr.Executable,
			"version":       nilIfEmpty(herdrVersion),
			"socket":        herdrSocket,
			"socketModes":   socketModes,
			"integrations":  integrations,
			"supervisedPid": pidOrNil(r.herdr.ServerPID()),
		},
		"healing": map[string]any{
			"reconciles": healing.Reconciles, "herdrRestarts": healing.HerdrRestarts,
			"faceRepairs": healing.FaceRepairs, "failures": healing.Failures,
			"lastAt": healing.LastAt, "lastReasons": healing.LastReasons, "lastError": healing.LastError,
			"backoffMs": backoff, "pending": pending, "running": running,
		},
		"faces": faces,
		"busy":  r.busy.Report(),
		"image": map[string]any{"digest": nilIfEmpty(r.opts.ImageDigest)},
	}
	if faces == nil {
		response["faces"] = []faceRecord{}
	}
	return response
}

// FaceState answers /internal/face/N, which cube-wait-face polls inside this microVM.
func (r *Runtime) FaceState(number int) map[string]any {
	// A shell-only session reaches this before anything has called /invocations, so asking
	// is what starts the machine.
	go func() { _ = r.Bootstrap() }()

	r.mu.Lock()
	state, phase := r.state, r.phase
	faceCount := r.faceCount
	faces := r.faces
	persistence := r.persistence
	bootMs := r.bootMs
	bootStartedAt := r.bootStartedAt
	r.mu.Unlock()

	elapsed := bootMs
	if state != "ready" {
		elapsed = time.Since(bootStartedAt).Milliseconds()
	}

	// Bounded by the ten-shell ceiling, not by the count currently rendered: a shell for
	// face 8 can only exist because the browser asked for eight faces, and it polls this
	// route while the workspace is still widening. A null terminalId means "not yet",
	// which is what cube-wait-face already waits on; an error would abort the face.
	known := number >= 1 && number <= facecount.Max
	var terminalID, paneID any
	if known && number-1 < len(faces) {
		terminalID = faces[number-1].TerminalID
		paneID = faces[number-1].PaneID
	}
	var failure any
	if !known {
		failure = fmt.Sprintf("face must be 1..%d", facecount.Max)
	}

	return map[string]any{
		"state": state, "phase": phase, "face": number, "faceCount": faceCount,
		"persistence": persistence, "elapsedMs": elapsed,
		"terminalId": terminalID, "paneId": paneID, "error": failure,
	}
}

// probe reports the four undocumented properties of a platform-spawned PTY, read from this
// process so there is something to compare a shell against.
func (r *Runtime) probe() map[string]any {
	r.mu.Lock()
	workdir := r.workdir
	herdrSocket := r.herdrSocket
	r.mu.Unlock()

	cwd, _ := os.Getwd()
	return map[string]any{
		"home":        nilIfEmpty(os.Getenv("HOME")),
		"uid":         os.Getuid(),
		"gid":         os.Getgid(),
		"term":        nilIfEmpty(os.Getenv("TERM")),
		"cwd":         cwd,
		"shell":       shell.Choose(orDefault(os.Getenv("CODING_CUBE_SHELL"), os.Getenv("SHELL"))),
		"go":          runtime.Version(),
		"platform":    runtime.GOOS + "/" + runtime.GOARCH,
		"herdrSocket": herdrSocket,
		"df":          capture("df", "-h", r.opts.Mount, "/", "/tmp"),
		"mounts":      r.mountTable(),
		"ls": map[string]any{
			r.opts.Mount: listDir(r.opts.Mount),
			r.opts.Home:  listDir(r.opts.Home),
			workdir:      listDir(workdir),
		},
	}
}

func (r *Runtime) runExec(cmd string) map[string]any {
	if !r.opts.Spike {
		return map[string]any{"error": "exec requires CODING_CUBE_SPIKE=1"}
	}
	if strings.TrimSpace(cmd) == "" {
		return map[string]any{"error": "exec requires a cmd string"}
	}
	ctx, cancel := contextWithTimeout(r.ctx, 60*time.Second)
	defer cancel()

	command := exec.CommandContext(ctx, "/bin/sh", "-c", cmd)
	var stdout, stderr strings.Builder
	command.Stdout = &stdout
	command.Stderr = &stderr
	err := command.Run()

	code := 0
	if err != nil {
		code = command.ProcessState.ExitCode()
		if stderr.Len() == 0 {
			stderr.WriteString(err.Error())
		}
	}
	return map[string]any{"code": code, "stdout": stdout.String(), "stderr": stderr.String()}
}

func (r *Runtime) mountTable() any {
	raw, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	var lines []string
	for line := range strings.SplitSeq(string(raw), "\n") {
		if strings.Contains(line, " "+r.opts.Mount+" ") || strings.Contains(line, " / ") {
			lines = append(lines, line)
		}
	}
	return lines
}

func listDir(target string) any {
	entries, err := os.ReadDir(target)
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	names := make([]string, 0, min(len(entries), 200))
	for index, entry := range entries {
		if index >= 200 {
			break
		}
		names = append(names, entry.Name())
	}
	return names
}

func capture(name string, args ...string) string {
	command := exec.Command(name, args...)
	out, err := command.CombinedOutput()
	if err != nil && len(out) == 0 {
		return "error: " + err.Error()
	}
	return strings.TrimSpace(string(out))
}

func errorString(err error) any {
	if err == nil {
		return nil
	}
	return err.Error()
}

func nilIfEmpty(value string) any {
	if value == "" {
		return nil
	}
	return value
}

func millisOrNil(at time.Time) any {
	if at.IsZero() {
		return nil
	}
	return at.UnixMilli()
}

func pidOrNil(pid int) any {
	if pid == 0 {
		return nil
	}
	return pid
}

func requestedOrNil(request facecount.Clamped) any {
	if !request.HasValue {
		return nil
	}
	return request.Requested
}

func contextWithTimeout(parent context.Context, timeout time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(parent, timeout)
}
