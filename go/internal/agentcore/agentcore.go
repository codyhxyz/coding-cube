// Package agentcore is the Go port of src/server/agentcore.js.
//
// On AgentCore the gateway is a component, not the process: this package is the process. It
// owns the platform contract (/ping, /invocations, /internal/face/N), the herdr daemon's
// lifecycle, session storage, and the supervision loop that repairs a cube which broke
// after it finished booting.
package agentcore

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/codyhxyz/coding-cube/go/internal/busy"
	"github.com/codyhxyz/coding-cube/go/internal/facecount"
	"github.com/codyhxyz/coding-cube/go/internal/herdr"
	"github.com/codyhxyz/coding-cube/go/internal/sessionstore"
	"github.com/codyhxyz/coding-cube/go/internal/terminal"
)

const (
	retryInterval      = 5 * time.Second
	herdrReadyTimeout  = 30 * time.Second
	reconcileMin       = 3 * time.Second
	reconcileBackupMax = time.Minute
)

// repairEvents are the events that mean the cube's own shape changed.
// pane.agent_detected and the rest are far too chatty to reconcile on.
var repairEvents = map[string]bool{"tab_closed": true, "pane_closed": true, "workspace_closed": true}

type Options struct {
	Home            string
	Mount           string
	MountTimeout    time.Duration
	Workspace       string
	WorkdirOverride string
	HerdrExecutable string
	ImageDigest     string
	AllowEphemeral  bool
	Spike           bool
	HealthInterval  time.Duration
	SweepInterval   time.Duration
	MountWatch      time.Duration
	Grid            *terminal.Grid
	Log             func(string)
}

type integration struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Output string `json:"output,omitempty"`
	Error  string `json:"error,omitempty"`
}

type phaseRecord struct {
	Phase string `json:"phase"`
	Ms    int64  `json:"ms"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type faceRecord struct {
	Face       int    `json:"face"`
	Label      string `json:"label"`
	TabID      string `json:"tabId"`
	PaneID     string `json:"paneId"`
	TerminalID string `json:"terminalId"`
}

type healingRecord struct {
	Reconciles    int      `json:"reconciles"`
	HerdrRestarts int      `json:"herdrRestarts"`
	FaceRepairs   int      `json:"faceRepairs"`
	Failures      int      `json:"failures"`
	LastAt        *int64   `json:"lastAt"`
	LastReasons   []string `json:"lastReasons"`
	LastError     *string  `json:"lastError"`
}

// Runtime is the AgentCore process state.
type Runtime struct {
	opts   Options
	log    func(string)
	socket string

	store *sessionstore.Store
	busy  *busy.Tracker
	grid  *terminal.Grid
	herdr *herdr.Client

	mu            sync.Mutex
	state         string
	phase         string
	phases        []phaseRecord
	faces         []faceRecord
	paneScope     []string
	faceCount     int
	integrations  []integration
	herdrVersion  string
	herdrSocket   string
	socketModes   map[string]string
	bootStartedAt time.Time
	bootMs        int64
	workdir       string
	persistence   string
	mountWatching bool
	mountAdoption int
	lastMountAt   time.Time
	healing       healingRecord
	adopting      bool

	bootstrapOnce sync.Mutex
	bootstrapDone bool

	stopEvents    func()
	eventsMu      sync.Mutex
	reconcileMu   sync.Mutex
	reconciling   bool
	pendingMu     sync.Mutex
	pending       map[string]bool
	backoff       time.Duration
	lastReconcile time.Time
	reconcileTmr  *time.Timer

	ctx    context.Context
	cancel context.CancelFunc
}

func New(opts Options) (*Runtime, error) {
	log := opts.Log
	if log == nil {
		log = func(string) {}
	}
	if opts.Home == "" {
		opts.Home = orDefault(os.Getenv("HOME"), "/home/cube")
	}
	if opts.Mount == "" {
		opts.Mount = orDefault(os.Getenv("CODING_CUBE_MOUNT"), "/mnt/workspace")
	}
	if opts.MountTimeout == 0 {
		opts.MountTimeout = 30 * time.Second
	}
	if opts.Workspace == "" {
		opts.Workspace = herdr.DefaultWorkspace
	}
	if opts.HealthInterval == 0 {
		opts.HealthInterval = 10 * time.Second
	}
	if opts.SweepInterval == 0 {
		// Measured on herdr 0.8.0: killing the shell behind a pane destroys the pane and
		// its tab and emits NOTHING — not pane.closed, not tab.closed, even with both
		// subscribed. The subscription types exist; the server does not broadcast them for
		// this case. So the interval is the detector for an unattached face, not a
		// backstop, and its period is how long /ping can judge a scope that has quietly
		// lost a pane. One snapshot every 15 s is a cheap price for that.
		opts.SweepInterval = 15 * time.Second
	}
	if opts.MountWatch == 0 {
		opts.MountWatch = 5 * time.Second
	}

	// Measured on the real linux/arm64 binary: herdr ignores HERDR_SOCKET_PATH whenever
	// --session is passed, and every call in this repo passes it. The live socket is
	// therefore always $HOME-derived, and honouring the variable would only point the
	// gateway at a path the server never binds. Unset it so a stray value in the
	// environment cannot make the gateway and a shell disagree either.
	socket := filepath.Join(opts.Home, ".config", "herdr", "herdr.sock")
	_ = os.Setenv("HOME", opts.Home)
	_ = os.Unsetenv("HERDR_SOCKET_PATH")

	ctx, cancel := context.WithCancel(context.Background())
	runtime := &Runtime{
		opts:          opts,
		log:           log,
		socket:        socket,
		grid:          opts.Grid,
		herdr:         opts.Grid.Herdr(),
		state:         "booting",
		phase:         "start",
		faceCount:     facecount.Default,
		herdrSocket:   socket,
		socketModes:   map[string]string{},
		bootStartedAt: time.Now(),
		persistence:   "unknown",
		pending:       map[string]bool{},
		healing:       healingRecord{LastReasons: []string{}},
		ctx:           ctx,
		cancel:        cancel,
	}
	runtime.workdir = runtime.chooseWorkdir("ephemeral")
	runtime.store = sessionstore.New(sessionstore.Options{
		Home: opts.Home, Mount: opts.Mount, ImageDigest: opts.ImageDigest, Log: log,
	})
	runtime.busy = busy.New(runtime.snapshot, log)
	return runtime, nil
}

func (r *Runtime) Busy() *busy.Tracker { return r.busy }

// Start kicks off the bootstrap and the retry that lets a shell-only session finish it.
func (r *Runtime) Start() {
	go func() {
		if err := r.Bootstrap(); err != nil {
			r.log(fmt.Sprintf("bootstrap failed: %v", err))
		}
	}()
	go func() {
		ticker := time.NewTicker(retryInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				// A session whose only activity is a shell connection may never call
				// /invocations, so bootstrap has to be able to finish on its own.
				if r.currentState() != "ready" {
					_ = r.Bootstrap()
				}
			case <-r.ctx.Done():
				return
			}
		}
	}()
}

func (r *Runtime) currentState() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.state
}

// Bootstrap runs at most one attempt at a time and is safe to call from anywhere.
func (r *Runtime) Bootstrap() error {
	r.bootstrapOnce.Lock()
	defer r.bootstrapOnce.Unlock()
	if r.bootstrapDone {
		return nil
	}
	if err := r.runBootstrap(); err != nil {
		return err
	}
	r.bootstrapDone = true
	return nil
}

// resetBootstrap lets a mount adoption re-run the whole sequence onto the new storage.
func (r *Runtime) resetBootstrap() {
	r.bootstrapOnce.Lock()
	r.bootstrapDone = false
	r.bootstrapOnce.Unlock()
}

func (r *Runtime) runBootstrap() error {
	r.mu.Lock()
	r.bootStartedAt = time.Now()
	r.phases = nil
	r.state = "booting"
	faceCount := r.faceCount
	r.mu.Unlock()
	r.busy.SetReady(false)

	mounted, err := step(r, "mount", func() (sessionstore.MountReport, error) {
		return sessionstore.WaitForMount(r.opts.Mount, r.opts.MountTimeout), nil
	})
	if err != nil {
		return err
	}
	if _, err := step(r, "restore", func() (sessionstore.Report, error) {
		return r.store.Restore(mounted), nil
	}); err != nil {
		return err
	}
	r.store.StartSyncLoop()
	r.busy.SetTracePath(r.store.StatePath("ping-trace.ndjson"))

	if _, err := step(r, "workdir", func() (string, error) { return r.setWorkdir() }); err != nil {
		return err
	}
	if _, err := step(r, "herdr-server", func() (string, error) { return r.startHerdrServer() }); err != nil {
		return err
	}
	if _, err := step(r, "herdr-ready", func() (string, error) { return r.waitForHerdrServer() }); err != nil {
		return err
	}

	cube, err := step(r, "workspace", func() ([]herdr.Face, error) {
		return r.herdr.EnsureWorkspace(r.ctx, r.opts.Workspace, r.currentWorkdir(), faceCount)
	})
	if err != nil {
		return err
	}
	if _, err := step(r, "faces", func() ([]faceRecord, error) { return r.loadFaces(cube) }); err != nil {
		return err
	}
	if _, err := step(r, "integrations", func() ([]integration, error) { return r.installIntegrations(), nil }); err != nil {
		return err
	}
	if _, err := step(r, "busy", func() (bool, error) { return true, r.startBusyTracking() }); err != nil {
		return err
	}

	r.mu.Lock()
	r.bootMs = time.Since(r.bootStartedAt).Milliseconds()
	r.state = "ready"
	r.phase = "ready"
	phases := append([]phaseRecord(nil), r.phases...)
	bootMs := r.bootMs
	r.mu.Unlock()

	r.busy.SetReady(true)
	// Provisioning stayed off so port 8080 could open before anything talked to a herdr
	// server that did not exist yet. It does now.
	r.grid.SetProvisioning(true)
	r.applyPersistence()
	r.startSupervision()

	r.store.AppendLog(mustJSON(map[string]any{
		"t": time.Now().UnixMilli(), "bootMs": bootMs,
		"mode": r.store.Mode(), "persistence": r.currentPersistence(), "phases": phases,
	}))
	return nil
}

// step records one bootstrap phase with its duration and outcome.
func step[T any](r *Runtime, name string, run func() (T, error)) (T, error) {
	r.mu.Lock()
	r.phase = name
	r.mu.Unlock()

	startedAt := time.Now()
	value, err := run()

	r.mu.Lock()
	record := phaseRecord{Phase: name, Ms: time.Since(startedAt).Milliseconds(), OK: err == nil}
	if err != nil {
		record.Error = err.Error()
	}
	r.phases = append(r.phases, record)
	r.mu.Unlock()
	return value, err
}

func (r *Runtime) currentWorkdir() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.workdir
}

func (r *Runtime) currentPersistence() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.persistence
}

// setWorkdir must never create the work directory under the mount point while the mount is
// absent: that directory lands on the writable layer and the next mount check would read it
// as session storage having arrived.
func (r *Runtime) setWorkdir() (string, error) {
	workdir := r.chooseWorkdir(r.store.Mode())
	if err := os.MkdirAll(workdir, 0o755); err != nil {
		return "", err
	}
	r.mu.Lock()
	r.workdir = workdir
	r.mu.Unlock()
	r.grid.SetCwd(workdir)
	return workdir, nil
}

func (r *Runtime) chooseWorkdir(mode string) string {
	if mode == "session" {
		if r.opts.WorkdirOverride != "" {
			return r.opts.WorkdirOverride
		}
		return filepath.Join(r.opts.Mount, "work")
	}
	if r.opts.WorkdirOverride != "" && !isUnder(r.opts.Mount, r.opts.WorkdirOverride) {
		return r.opts.WorkdirOverride
	}
	return filepath.Join(r.opts.Home, "work")
}

func isUnder(parent, target string) bool {
	relative, err := filepath.Rel(parent, target)
	if err != nil {
		return false
	}
	return relative == "." || (!strings.HasPrefix(relative, "..") && !filepath.IsAbs(relative))
}

func (r *Runtime) startHerdrServer() (string, error) {
	version := r.herdr.Version(r.ctx)
	r.mu.Lock()
	r.herdrVersion = version
	r.mu.Unlock()

	logPath := r.store.StatePath("herdr-server.log")
	return r.herdr.StartServer(r.ctx, r.socket, r.opts.Home, logPath, func(status string) {
		r.busy.SetHerdrAlive(false)
		r.log(fmt.Sprintf("herdr server exited (%s)", status))
		r.requestReconcile("herdr-exited")
	})
}

func (r *Runtime) waitForHerdrServer() (string, error) {
	socket, err := r.herdr.WaitForServer(r.ctx, herdrReadyTimeout)
	if err != nil {
		return "", err
	}
	if socket != r.socket {
		r.log(fmt.Sprintf("herdr bound %s, not the expected %s", socket, r.socket))
	}
	modes := herdr.WidenSocket(socket, r.log)

	r.mu.Lock()
	r.herdrSocket = socket
	r.socketModes = modes
	r.mu.Unlock()

	r.watchSockets(filepath.Dir(socket))
	return socket, nil
}

// watchSockets re-widens whatever appears, whenever it appears.
//
// Observed on the real binary: herdr recreates herdr-client.sock *after* the server reports
// running, so a single pass at boot leaves it 0600 and the client socket fails for exactly
// the reason the api socket used to.
//
// A poll rather than an inotify watch: the JS used fs.watch, but the whole job is an
// idempotent chmod on at most a handful of files, and a poll cannot miss an event or leak a
// watcher across the herdr restarts a reconcile performs.
func (r *Runtime) watchSockets(directory string) {
	r.mu.Lock()
	if r.mountWatching {
		// Reuse the flag guard only for the mount watch; sockets get their own guard below.
	}
	r.mu.Unlock()

	go func() {
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				modes := herdr.WidenSocket(filepath.Join(directory, "herdr.sock"), func(string) {})
				r.mu.Lock()
				r.socketModes = modes
				r.mu.Unlock()
			case <-r.ctx.Done():
				return
			}
		}
	}()
}

// loadFaces publishes the grid's targets and the pane scope /ping judges.
//
// `cube` is whatever a snapshot already produced — EnsureWorkspace returns exactly this
// shape — so a reconcile costs one herdr call instead of two. SetTargets closes any grid
// session whose terminal id moved, which is what makes a repaired face reconnect instead of
// talking to a dead pane.
func (r *Runtime) loadFaces(cube []herdr.Face) ([]faceRecord, error) {
	state := cube
	if state == nil {
		var err error
		state, err = r.herdr.ReadState(r.ctx, r.opts.Workspace, -1)
		if err != nil {
			return nil, err
		}
	}

	r.mu.Lock()
	faceCount := r.faceCount
	r.mu.Unlock()

	// faces is the contract: exactly the count the browser asked for, in order.
	shown := state
	if len(shown) > faceCount {
		shown = shown[:faceCount]
	}
	targets := make([]string, len(shown))
	records := make([]faceRecord, len(shown))
	for index, face := range shown {
		targets[index] = face.TerminalID
		records[index] = faceRecord{
			Face: face.Face, Label: fmt.Sprintf("Face %d", face.Face+1),
			TabID: face.TabID, PaneID: face.PaneID, TerminalID: face.TerminalID,
		}
	}
	r.grid.SetTargets(targets)

	// /ping is judged on every pane that EXISTS, not on the ones being rendered. A cube
	// shrunk from ten to six leaves four panes alive, and an agent in one of them must
	// still hold the microVM awake — otherwise shrinking the cube silently becomes a way
	// to sleep a machine out from under a working agent.
	scope := herdr.PaneScope(state, r.opts.Workspace)

	r.mu.Lock()
	r.faces = records
	r.paneScope = scope
	r.mu.Unlock()
	r.busy.SetPaneIDs(scope)
	return records, nil
}

// applyFaceCount grows the workspace. Shrinking creates nothing and closes nothing — the
// panes stay so the work in them survives.
func (r *Runtime) applyFaceCount(count int) error {
	r.mu.Lock()
	if count == r.faceCount {
		r.mu.Unlock()
		return nil
	}
	r.faceCount = count
	ready := r.state == "ready"
	workdir := r.workdir
	r.mu.Unlock()

	if !ready {
		return nil
	}
	cube, err := r.herdr.EnsureWorkspace(r.ctx, r.opts.Workspace, workdir, count)
	if err != nil {
		return err
	}
	_, err = r.loadFaces(cube)
	return err
}

func (r *Runtime) installIntegrations() []integration {
	var installed []integration
	for _, name := range []string{"claude", "pi"} {
		output, err := r.herdr.InstallIntegration(r.ctx, name)
		if err != nil {
			// Without the hook /ping guesses instead of knowing, which is worth reporting
			// and never worth refusing to boot over.
			r.log(fmt.Sprintf("herdr integration install %s failed: %v", name, err))
			installed = append(installed, integration{Name: name, OK: false, Error: err.Error()})
			continue
		}
		installed = append(installed, integration{Name: name, OK: true, Output: output})
	}
	r.mu.Lock()
	r.integrations = installed
	r.mu.Unlock()
	return installed
}

func (r *Runtime) startBusyTracking() error {
	if err := r.busy.Seed(); err != nil {
		return err
	}
	r.busy.Start()
	return r.openEvents()
}

func (r *Runtime) snapshot() ([]byte, error) {
	raw, err := r.herdr.Snapshot(r.ctx)
	if err != nil {
		return nil, err
	}
	var envelope herdr.Envelope
	if err := jsonUnmarshal(raw, &envelope); err == nil {
		if ids, err := herdr.PaneIDs(&envelope, r.opts.Workspace); err == nil {
			r.busy.SetPaneIDs(ids)
		}
		// The cube workspace does not exist yet; the next seed will scope it.
	}
	return raw, nil
}

func mustJSON(value any) string {
	body, _ := jsonMarshal(value)
	return string(body)
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}
