// Package busy is the Go port of src/server/busy.js.
//
// It answers one question — may AgentCore sleep this microVM — and every constant here was
// measured rather than chosen. Getting it wrong in either direction costs real money or
// real work: latch busy and an idle cube bills to maxLifetime, report healthy too eagerly
// and a working microVM is destroyed under an agent mid-task.
package busy

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	reseedInterval = time.Minute
	// Staleness must outlast the re-seed interval. A shorter window guarantees the cache
	// goes stale between every pair of re-seeds, and each flip rewrites
	// `time_of_last_update` — which is precisely what stops AgentCore's idle timeout from
	// ever firing, so a cube with nothing running bills until maxLifetime.
	staleAfter = reseedInterval * 2
	// A degraded reading holds HealthyBusy so a blip cannot get a working microVM
	// destroyed — but only for a while. Measured on the spike: with herdr dead,
	// HealthyBusy latched from t=100s to t=160s and would have held to maxLifetime, so a
	// cube that broke ten seconds after boot billed for a full hour. The files are on
	// session storage either way, so an unrecoverable cube must be allowed to sleep; the
	// human loses a wake-up, not their work.
	//
	// Measured from the last snapshot that actually answered, because that is the last
	// moment busy-ness was known rather than assumed.
	giveUpAfter = 5 * time.Minute
	// Shorter when herdr is not merely quiet but confirmed gone and the supervisor has
	// failed to bring it back — there is nothing left to wait for.
	herdrDownGiveUpAfter = 2 * time.Minute

	forkThrottle    = 5 * time.Second
	forkThrottleMax = time.Minute

	// Append-and-rotate: the JS used to rewrite a 2000-line file to session storage once a
	// second, which is megabytes an hour of NFS traffic against a 1 GB mount to record
	// that nothing changed. Only new lines are written, and the file rotates by rename at
	// a byte cap. The format is unchanged — one JSON object per line — so `tail` still works.
	traceMaxBytes   = 512 * 1024
	tracePendingMax = 2000
)

// Statuses is the agent-status enum, verified against the real linux/arm64 binary
// (`herdr agent wait --until`).
var Statuses = map[string]bool{"idle": true, "working": true, "blocked": true, "done": true, "unknown": true}

// PaneBusy reports whether a pane's agent status counts as busy.
//
// Only `working` is busy. `blocked` is an agent waiting on the human, which is exactly when
// sleeping the microVM is correct, and a freshly created pane reports `unknown`, so treating
// that as busy would mean a new workspace never sleeps at all.
func PaneBusy(status string) bool { return status == "working" }

type paneState struct {
	Status   string
	HasAgent bool
	Source   string
	At       time.Time
}

// Snapshot is the herdr envelope shape the seed reads.
type Snapshot struct {
	Result struct {
		Snapshot *struct {
			Agents []struct {
				PaneID string `json:"pane_id"`
			} `json:"agents"`
			Panes []struct {
				PaneID      string          `json:"pane_id"`
				AgentStatus string          `json:"agent_status"`
				Agent       json.RawMessage `json:"agent"`
			} `json:"panes"`
		} `json:"snapshot"`
	} `json:"result"`
}

// Event is one herdr event message.
type Event struct {
	Event string `json:"event"`
	Data  struct {
		PaneID      string          `json:"pane_id"`
		AgentStatus string          `json:"agent_status"`
		Agent       json.RawMessage `json:"agent"`
	} `json:"data"`
}

// Tracker is the busy cache. Every method is safe to call from any goroutine.
type Tracker struct {
	// RunSnapshot fetches a fresh herdr snapshot. Optional; without it the cache can only
	// be corrected by events.
	RunSnapshot func() ([]byte, error)
	// Log receives operational warnings.
	Log func(string)
	// ShellActiveWindow is how long after a PTY's last output a shell still counts as in
	// use. An attached WebSocket on its own would hold the microVM awake for as long as a
	// browser tab is open, which is the same never-sleep bug from the other end. A shell
	// only counts while its PTY is still producing output — echo means typing counts, and
	// a build's own output counts.
	ShellActiveWindow time.Duration

	mu    sync.Mutex
	panes map[string]paneState
	scope []string

	tracePath    string
	tracePending []string
	traceBytes   int
	traceDropped int
	traceFresh   bool
	traceTimer   *time.Timer

	seededAt        time.Time
	seeding         bool
	seedWait        chan struct{}
	lastForkAt      time.Time
	forkThrottle    time.Duration
	herdrDownAt     time.Time
	eventsConnected bool
	ready           bool
	notReadyAt      time.Time
	holdUntil       time.Time
	inFlight        int
	attachedShells  int
	shellOutputAt   time.Time
	persistence     string
	seenEventKinds  map[string]bool

	// reported is only ever written when the answer flips: a `time_of_last_update` that
	// advances on every ping tells AgentCore the session is changing continuously, and the
	// idle timeout then never fires.
	reportedStatus string
	reportedSince  time.Time

	reseedStop chan struct{}
	closed     bool
}

func New(runSnapshot func() ([]byte, error), log func(string)) *Tracker {
	if log == nil {
		log = func(string) {}
	}
	window := 5 * time.Minute
	if raw := os.Getenv("CODING_CUBE_SHELL_ACTIVE_MS"); raw != "" {
		if ms, err := time.ParseDuration(raw + "ms"); err == nil && ms > 0 {
			window = ms
		}
	}
	now := time.Now()
	return &Tracker{
		RunSnapshot:       runSnapshot,
		Log:               log,
		ShellActiveWindow: window,
		panes:             map[string]paneState{},
		seenEventKinds:    map[string]bool{},
		forkThrottle:      forkThrottle,
		notReadyAt:        now,
		persistence:       "unknown",
		reportedStatus:    "HealthyBusy",
		reportedSince:     now,
	}
}

func (t *Tracker) remember(paneID, status string, hasAgent *bool, source string) {
	if paneID == "" {
		return
	}
	previous, existed := t.panes[paneID]
	next := paneState{Status: status, Source: source, At: time.Now()}
	if !Statuses[status] {
		if existed {
			next.Status = previous.Status
		} else {
			next.Status = "unknown"
		}
	}
	// `agent` is optional on the event payload, so an event that omits it must not erase
	// what the last full snapshot knew. The 60 s re-seed is the correction mechanism.
	if hasAgent == nil {
		next.HasAgent = existed && previous.HasAgent
	} else {
		next.HasAgent = *hasAgent
	}
	t.panes[paneID] = next
}

// Decision is one evaluation of the cache.
type Decision struct {
	Busy   bool
	Reason string
	Panes  map[string]PaneReport
	Shells ShellReport
}

type PaneReport struct {
	Status   *string `json:"status"`
	HasAgent bool    `json:"hasAgent"`
	Busy     bool    `json:"busy"`
}

type ShellReport struct {
	Attached     int    `json:"attached"`
	LastOutputAt *int64 `json:"lastOutputAt"`
	Active       bool   `json:"active"`
}

// decide must be called with the lock held.
func (t *Tracker) decide(now time.Time) Decision {
	per := map[string]PaneReport{}
	busy := false
	for _, paneID := range t.scope {
		pane, ok := t.panes[paneID]
		paneIsBusy := ok && PaneBusy(pane.Status)
		report := PaneReport{HasAgent: ok && pane.HasAgent, Busy: paneIsBusy}
		if ok {
			status := pane.Status
			report.Status = &status
		}
		per[paneID] = report
		busy = busy || paneIsBusy
	}

	// Herdr sees agents, not people. A human in vim across six faces registers as six idle
	// panes, and the microVM would be destroyed with the WebSockets still attached.
	shells := ShellReport{Attached: t.attachedShells}
	if !t.shellOutputAt.IsZero() {
		at := t.shellOutputAt.UnixMilli()
		shells.LastOutputAt = &at
		shells.Active = t.attachedShells > 0 && now.Sub(t.shellOutputAt) < t.ShellActiveWindow
	}

	reason := ""
	if busy {
		reason = "pane"
	}

	switch {
	// Same unbounded latch from the other end: a cube whose bootstrap never succeeds is
	// never `ready`, and 'booting' would have held HealthyBusy to maxLifetime just as
	// surely as a dead herdr did. Cold start is measured at 1342 ms; anything still
	// booting after giveUpAfter is not going to finish, and falling through here lands it
	// on 'unrecoverable' below.
	case !t.ready && now.Sub(t.notReadyAt) < giveUpAfter:
		busy, reason = true, "booting"
	case t.holdUntil.After(now):
		busy, reason = true, "hold"
	case t.inFlight > 0:
		busy, reason = true, "invocation"
	case !busy && shells.Active:
		busy, reason = true, "shell"
	case !busy && !t.eventsConnected && now.Sub(t.seededAt) > staleAfter:
		// Nothing has confirmed this cache recently, and reporting Healthy from a stale
		// one hands AgentCore a reason to destroy a working microVM. But the wait is
		// bounded: past the give-up window this is not a blip, it is a cube that cannot
		// answer, and holding it awake only burns money.
		t.forkSoonLocked()
		if t.givenUp(now) {
			busy, reason = false, "unrecoverable"
		} else {
			busy, reason = true, "stale"
		}
	}
	return Decision{Busy: busy, Reason: reason, Panes: per, Shells: shells}
}

func (t *Tracker) givenUp(now time.Time) bool {
	if now.Sub(t.seededAt) > giveUpAfter {
		return true
	}
	return !t.herdrDownAt.IsZero() && now.Sub(t.herdrDownAt) > herdrDownGiveUpAfter
}

// forkSoonLocked must be called with the lock held.
func (t *Tracker) forkSoonLocked() {
	now := time.Now()
	if t.RunSnapshot == nil || t.seeding || now.Sub(t.lastForkAt) < t.forkThrottle {
		return
	}
	t.lastForkAt = now
	go func() { _ = t.Seed() }()
}

// Seed reads a full herdr snapshot into the cache. The `agent` key is optional on the event
// payload, so the cache drifts; a full snapshot is the only thing that corrects it.
func (t *Tracker) Seed() error {
	t.mu.Lock()
	if t.RunSnapshot == nil {
		t.mu.Unlock()
		return fmt.Errorf("no snapshot source")
	}
	if t.seeding {
		wait := t.seedWait
		t.mu.Unlock()
		if wait != nil {
			<-wait
		}
		return nil
	}
	t.seeding = true
	t.seedWait = make(chan struct{})
	wait := t.seedWait
	run := t.RunSnapshot
	t.mu.Unlock()

	raw, err := run()
	var snapshot Snapshot
	if err == nil {
		if jsonErr := json.Unmarshal(raw, &snapshot); jsonErr != nil {
			err = jsonErr
		} else if snapshot.Result.Snapshot == nil {
			err = fmt.Errorf("HerdR snapshot is missing")
		}
	}

	t.mu.Lock()
	t.seeding = false
	t.seedWait = nil
	if err != nil {
		// Every failed probe forks a herdr that is not answering. Back off, or a dead cube
		// spawns a process every five seconds until maxLifetime.
		t.forkThrottle = min(t.forkThrottle*2, forkThrottleMax)
		t.mu.Unlock()
		close(wait)
		return err
	}

	withAgents := map[string]bool{}
	for _, agent := range snapshot.Result.Snapshot.Agents {
		withAgents[agent.PaneID] = true
	}
	traced := make([]map[string]any, 0, len(snapshot.Result.Snapshot.Panes))
	for _, pane := range snapshot.Result.Snapshot.Panes {
		has := len(pane.Agent) > 0 && string(pane.Agent) != "null" || withAgents[pane.PaneID]
		t.remember(pane.PaneID, pane.AgentStatus, &has, "seed")
		traced = append(traced, map[string]any{"pane_id": pane.PaneID, "agent_status": pane.AgentStatus})
	}
	t.seededAt = time.Now()
	t.forkThrottle = forkThrottle
	t.recordLocked("seed", map[string]any{"panes": traced})
	t.mu.Unlock()
	close(wait)
	return nil
}

func (t *Tracker) SetPaneIDs(ids []string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.scope = append([]string(nil), ids...)
}

func (t *Tracker) SetTracePath(value string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if value == t.tracePath {
		return
	}
	t.tracePath = value
	t.traceBytes = 0
	// Deliberately not a stat(): session storage caches attributes for an hour with no
	// close-to-open consistency, so the size this microVM would read for a file the last
	// one wrote is not evidence of anything. Retiring the previous generation costs one
	// rename and makes the byte count exact.
	t.traceFresh = true
}

func (t *Tracker) SetHerdrAlive(alive bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if alive {
		t.herdrDownAt = time.Time{}
	} else if t.herdrDownAt.IsZero() {
		t.herdrDownAt = time.Now()
	}
}

// SetReady flips only on the edge. The bootstrap calls SetReady(false) on every retry, and
// restarting the clock each time is how "bounded" becomes "forever".
func (t *Tracker) SetReady(value bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if value == t.ready {
		return
	}
	t.ready = value
	if value {
		t.notReadyAt = time.Time{}
	} else {
		t.notReadyAt = time.Now()
	}
}

func (t *Tracker) SetPersistence(value string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.persistence = value
}

// SetAttachedShells counts rather than latches: a face whose browser tab is closed stops
// holding the machine open as soon as the count drops.
func (t *Tracker) SetAttachedShells(count int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.attachedShells = max(0, count)
}

func (t *Tracker) NoteShellOutput() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if now := time.Now(); now.After(t.shellOutputAt) {
		t.shellOutputAt = now
	}
}

func (t *Tracker) SetEventsConnected(value bool) {
	t.mu.Lock()
	t.eventsConnected = value
	if !value {
		t.forkSoonLocked()
	}
	t.mu.Unlock()
}

func (t *Tracker) Hold(seconds float64) time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	span := max(0, min(3600, seconds))
	t.holdUntil = time.Now().Add(time.Duration(span * float64(time.Second)))
	return t.holdUntil
}

func (t *Tracker) BeginInvocation() {
	t.mu.Lock()
	t.inFlight++
	t.mu.Unlock()
}

func (t *Tracker) EndInvocation() {
	t.mu.Lock()
	t.inFlight = max(0, t.inFlight-1)
	t.mu.Unlock()
}

// OnEvent folds a herdr event into the cache.
//
// Measured on herdr 0.8.0: a broadcast event arrives underscored ("pane_agent_detected")
// but a per-pane subscription echoes the subscription type back verbatim and dotted
// ("pane.agent_status_changed"), and that subscription cannot be opened without a pane_id
// filter. Matching one spelling silently drops every status change and leaves /ping relying
// on the 60 s re-seed, so compare on a normalised name.
func (t *Tracker) OnEvent(raw []byte) {
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil || event.Event == "" {
		return
	}
	kind := strings.ReplaceAll(event.Event, ".", "_")

	t.mu.Lock()
	defer t.mu.Unlock()

	if kind == "pane_agent_status_changed" {
		var has *bool
		if len(event.Data.Agent) > 0 {
			value := string(event.Data.Agent) != "null"
			has = &value
		}
		t.remember(event.Data.PaneID, event.Data.AgentStatus, has, "event")
		t.recordLocked("event", map[string]any{"event": event.Event, "pane_id": event.Data.PaneID, "agent_status": event.Data.AgentStatus})
		return
	}
	if kind != "pane_agent_detected" {
		return
	}

	// The verified schema covers PaneAgentStatusChangedEvent only, so this payload's field
	// names are a guess until the spike reads the trace. Log the shape once rather than
	// pretend to know it.
	if !t.seenEventKinds[kind] {
		t.seenEventKinds[kind] = true
		t.Log(fmt.Sprintf("herdr %s payload seen; pane_id=%q agent_status=%q", kind, event.Data.PaneID, event.Data.AgentStatus))
	}
	if event.Data.PaneID != "" {
		yes := true
		t.remember(event.Data.PaneID, event.Data.AgentStatus, &yes, "event")
	}
	t.recordLocked("event", map[string]any{"event": event.Event, "pane_id": event.Data.PaneID, "agent_status": event.Data.AgentStatus})
}

// Status is the /ping body.
type Status struct {
	Status           string `json:"status"`
	TimeOfLastUpdate int64  `json:"time_of_last_update"`
	Persistence      string `json:"persistence"`
}

func (t *Tracker) Status() Status {
	t.mu.Lock()
	defer t.mu.Unlock()
	decision := t.decide(time.Now())
	status := "Healthy"
	if decision.Busy {
		status = "HealthyBusy"
	}
	// A stale cache is a degraded reading, not a state change: it holds HealthyBusy until
	// a fork lands but never moves `since`. Letting it move the timestamp is what made an
	// idle cube advertise a continuous status change forever, and the idle timeout then
	// never fires.
	if decision.Reason != "stale" && status != t.reportedStatus {
		t.reportedStatus = status
		t.reportedSince = time.Now()
	}
	// The status reported is the one just computed; only the timestamp is latched.
	// Returning the latched status instead would let a stale reading pin the answer to
	// whatever it was before the cache went stale.
	return Status{Status: status, TimeOfLastUpdate: t.reportedSince.Unix(), Persistence: t.persistence}
}

// Report is the diagnostic body carried on /invocations.
func (t *Tracker) Report() map[string]any {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := time.Now()
	decision := t.decide(now)

	var herdrDownAt any
	if !t.herdrDownAt.IsZero() {
		herdrDownAt = t.herdrDownAt.UnixMilli()
	}
	holdLeft := 0
	if t.holdUntil.After(now) {
		holdLeft = int(t.holdUntil.Sub(now).Seconds() + 0.999)
	}
	var seededAt int64
	if !t.seededAt.IsZero() {
		seededAt = t.seededAt.UnixMilli()
	}

	return map[string]any{
		"busy":            decision.Busy,
		"reason":          nilIfEmpty(decision.Reason),
		"ready":           t.ready,
		"eventsConnected": t.eventsConnected,
		"persistence":     t.persistence,
		"inFlight":        t.inFlight,
		"holdSecondsLeft": holdLeft,
		"seededAt":        seededAt,
		"staleMs":         staleAfter.Milliseconds(),
		"giveUpMs":        giveUpAfter.Milliseconds(),
		"herdrDownAt":     herdrDownAt,
		"shells":          decision.Shells,
		"trace": map[string]any{
			"path": nilIfEmpty(t.tracePath), "bytes": t.traceBytes,
			"pending": len(t.tracePending), "dropped": t.traceDropped,
		},
		"tracePath": nilIfEmpty(t.tracePath),
		"panes":     decision.Panes,
	}
}

// Start begins the 60-second re-seed loop.
func (t *Tracker) Start() {
	t.mu.Lock()
	if t.reseedStop != nil {
		t.mu.Unlock()
		return
	}
	stop := make(chan struct{})
	t.reseedStop = stop
	t.mu.Unlock()

	go func() {
		ticker := time.NewTicker(reseedInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				if err := t.Seed(); err != nil {
					t.Log(fmt.Sprintf("ping re-seed failed: %v", err))
				}
			case <-stop:
				return
			}
		}
	}()
}

func (t *Tracker) Close() {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	if t.reseedStop != nil {
		close(t.reseedStop)
		t.reseedStop = nil
	}
	if t.traceTimer != nil {
		t.traceTimer.Stop()
		t.traceTimer = nil
	}
	t.mu.Unlock()
	t.flushTrace()
}

// recordLocked queues one trace line. Must be called with the lock held.
func (t *Tracker) recordLocked(kind string, payload any) {
	if t.tracePath == "" {
		return
	}
	if len(t.tracePending) >= tracePendingMax {
		t.tracePending = t.tracePending[1:]
		t.traceDropped++
	}
	decision := t.decide(time.Now())
	line, err := json.Marshal(map[string]any{
		"t": time.Now().UnixMilli(), "kind": kind, "payload": payload,
		"decided": map[string]any{"busy": decision.Busy, "reason": nilIfEmpty(decision.Reason)},
	})
	if err != nil {
		return
	}
	t.tracePending = append(t.tracePending, string(line))
	if t.traceTimer != nil {
		return
	}
	t.traceTimer = time.AfterFunc(time.Second, func() {
		t.mu.Lock()
		t.traceTimer = nil
		t.mu.Unlock()
		t.flushTrace()
	})
}

func (t *Tracker) flushTrace() {
	t.mu.Lock()
	// Taken before the write so a record during the append is neither written twice nor
	// lost.
	if t.tracePath == "" || len(t.tracePending) == 0 {
		t.mu.Unlock()
		return
	}
	path := t.tracePath
	lines := t.tracePending
	t.tracePending = nil
	fresh := t.traceFresh
	bytes := t.traceBytes
	t.traceFresh = false
	t.mu.Unlock()

	chunk := strings.Join(lines, "\n") + "\n"
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Log(fmt.Sprintf("ping trace append failed: %v", err))
		return
	}
	// Rotate before appending so the cap is never exceeded, and by rename so a reader
	// following the file sees a clean cut rather than a truncation.
	if fresh || bytes+len(chunk) > traceMaxBytes {
		_ = os.Rename(path, path+".1")
		bytes = 0
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Log(fmt.Sprintf("ping trace append failed: %v", err))
		return
	}
	written, err := file.WriteString(chunk)
	file.Close()
	if err != nil {
		t.Log(fmt.Sprintf("ping trace append failed: %v", err))
		return
	}

	t.mu.Lock()
	t.traceBytes = bytes + written
	t.mu.Unlock()
}

func nilIfEmpty(value string) any {
	if value == "" {
		return nil
	}
	return value
}
