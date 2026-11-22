package agentcore

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/codyhxyz/coding-cube/go/internal/sessionstore"
)

// startSupervision makes the idempotent repair reachable while the cube is ready.
//
// EnsureWorkspace has always been able to heal a cube whose tabs went away — it just only
// ever ran inside the bootstrap, and the retry that calls the bootstrap is gated on
// state != 'ready'. So a cube that finished booting and then broke stayed broken: herdr
// stayed dead, and a face whose shell exited took its tab with it, silently shrinking the
// pane scope /ping judges.
func (r *Runtime) startSupervision() {
	go r.everyUntilDone(r.opts.HealthInterval, func() {
		if err := r.checkHerdr(); err != nil {
			r.log(fmt.Sprintf("herdr health check failed: %v", err))
		}
	})
	go r.everyUntilDone(r.opts.SweepInterval, func() { r.requestReconcile("sweep") })
	// Herdr only ever sees agents. A person reading a build log or sitting in vim is
	// invisible to it, so sample the grid directly for how many clients are attached. The
	// PTY output timestamps arrive through the grid's OnOutput hook rather than a poll.
	go r.everyUntilDone(time.Second, func() {
		r.busy.SetAttachedShells(r.grid.AttachedClients())
	})
}

func (r *Runtime) everyUntilDone(interval time.Duration, run func()) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			run()
		case <-r.ctx.Done():
			return
		}
	}
}

func (r *Runtime) checkHerdr() error {
	r.mu.Lock()
	skip := r.state != "ready" || r.adopting
	r.mu.Unlock()
	if skip || r.isReconciling() {
		return nil
	}
	if r.herdr.RunningSocket(r.ctx) != "" {
		return nil
	}
	r.busy.SetHerdrAlive(false)
	r.requestReconcile("herdr-down")
	return nil
}

func (r *Runtime) isReconciling() bool {
	r.reconcileMu.Lock()
	defer r.reconcileMu.Unlock()
	return r.reconciling
}

// requestReconcile schedules a pass through one coalescing timer with a floor and a failure
// backoff.
//
// Signals are cheap and arrive in bursts — six tab.closed events land together when a
// workspace is torn down — so the scheduler, not the caller, decides how often a pass
// actually runs. A reconcile can therefore never spin: every path to a pass goes through
// this delay, and a pass that fails only makes the next one later.
func (r *Runtime) requestReconcile(reason string) {
	r.mu.Lock()
	skip := r.state != "ready" || r.adopting
	r.mu.Unlock()
	if skip {
		return
	}

	r.pendingMu.Lock()
	r.pending[reason] = true
	r.pendingMu.Unlock()

	r.reconcileMu.Lock()
	defer r.reconcileMu.Unlock()
	if r.reconciling || r.reconcileTmr != nil {
		return
	}
	wait := max(0, time.Until(r.lastReconcile.Add(reconcileMin+r.backoff)))
	r.reconcileTmr = time.AfterFunc(wait, func() {
		r.reconcileMu.Lock()
		r.reconcileTmr = nil
		r.reconciling = true
		r.reconcileMu.Unlock()

		r.reconcile()

		r.reconcileMu.Lock()
		r.reconciling = false
		r.reconcileMu.Unlock()

		// Anything that arrived mid-pass gets its own scheduled pass rather than a
		// recursive one.
		r.pendingMu.Lock()
		outstanding := len(r.pending)
		r.pendingMu.Unlock()
		if outstanding > 0 {
			r.requestReconcile("deferred")
		}
	})
}

func (r *Runtime) reconcile() {
	r.pendingMu.Lock()
	reasons := make([]string, 0, len(r.pending))
	for reason := range r.pending {
		reasons = append(reasons, reason)
	}
	sort.Strings(reasons)
	r.pending = map[string]bool{}
	r.pendingMu.Unlock()

	now := time.Now()
	r.reconcileMu.Lock()
	r.lastReconcile = now
	r.reconcileMu.Unlock()

	r.mu.Lock()
	r.healing.Reconciles++
	at := now.UnixMilli()
	r.healing.LastAt = &at
	r.healing.LastReasons = reasons
	workdir := r.workdir
	faceCount := r.faceCount
	before := strings.Join(r.paneScope, ",")
	r.mu.Unlock()

	err := r.runReconcile(reasons, workdir, faceCount, before)

	r.mu.Lock()
	defer r.mu.Unlock()
	if err == nil {
		r.backoffReset()
		r.healing.LastError = nil
		return
	}
	r.healing.Failures++
	message := err.Error()
	r.healing.LastError = &message

	r.reconcileMu.Lock()
	r.backoff = min(max(reconcileMin, r.backoff*2), reconcileBackupMax)
	backoff := r.backoff
	r.reconcileMu.Unlock()

	r.log(fmt.Sprintf("reconcile failed (%s): %v; next attempt in %s", strings.Join(reasons, ", "), err, backoff))
	go r.requestReconcile("retry")
}

func (r *Runtime) backoffReset() {
	r.reconcileMu.Lock()
	r.backoff = 0
	r.reconcileMu.Unlock()
}

func (r *Runtime) runReconcile(reasons []string, workdir string, faceCount int, before string) error {
	if r.herdr.RunningSocket(r.ctx) == "" {
		r.busy.SetHerdrAlive(false)
		r.log(fmt.Sprintf("herdr is not answering (%s); restarting it", strings.Join(reasons, ", ")))
		if _, err := r.startHerdrServer(); err != nil {
			return err
		}
		if _, err := r.waitForHerdrServer(); err != nil {
			return err
		}
		r.mu.Lock()
		r.healing.HerdrRestarts++
		r.mu.Unlock()
		// The hooks register by absolute path against the live home, and a server that
		// just came back has not read them.
		r.installIntegrations()
		if err := r.openEvents(); err != nil {
			return err
		}
	}
	r.busy.SetHerdrAlive(true)

	// Idempotent by construction: it recreates only the faces that are missing and leaves
	// every unrelated workspace and tab alone. It never removes one.
	cube, err := r.herdr.EnsureWorkspace(r.ctx, r.opts.Workspace, workdir, faceCount)
	if err != nil {
		return err
	}
	if _, err := r.loadFaces(cube); err != nil {
		return err
	}

	// Compare pane ids, not terminal ids: the pane id is what the event stream subscribes
	// to, so it is the thing whose change has to invalidate the stream. The whole scope,
	// not the rendered faces — the stream watches hidden panes too, and a hidden pane that
	// moved is an agent nothing is listening to.
	r.mu.Lock()
	repaired := strings.Join(r.paneScope, ",") != before
	if repaired {
		r.healing.FaceRepairs++
	}
	r.mu.Unlock()
	if repaired {
		r.log(fmt.Sprintf("restored the cube workspace (%s)", strings.Join(reasons, ", ")))
	}

	// `pane.agent_status_changed` cannot be subscribed to without a pane_id filter, so the
	// subscription is pinned to the pane ids that existed when the stream opened. A
	// repaired face gets a NEW pane id, and the old subscription goes on watching a pane
	// that no longer exists — measured: herdr reported the repaired pane `working` for
	// 10 s while the gateway's cache still said `done` and /ping still said Healthy. Only
	// the 60 s re-seed corrected it, so every repaired face carried a blind window in
	// which an agent could start and finish unseen. Reopening the stream re-reads the live
	// pane ids, which is the whole fix; the re-seed after it is what makes the new
	// subscription's cache correct from its first moment rather than from its first event.
	if !r.eventsOpen() || repaired {
		if err := r.openEvents(); err != nil {
			return err
		}
	}
	if repaired {
		if err := r.busy.Seed(); err != nil {
			return err
		}
	}
	return nil
}

func (r *Runtime) eventsOpen() bool {
	r.eventsMu.Lock()
	defer r.eventsMu.Unlock()
	return r.stopEvents != nil
}

// openEvents is serialised: both the 5 s retry and a reconcile can decide to reopen the
// stream, and without a guard the loser leaks a live socket that nothing will ever stop.
func (r *Runtime) openEvents() error {
	r.eventsMu.Lock()
	defer r.eventsMu.Unlock()

	if r.stopEvents != nil {
		r.stopEvents()
		r.stopEvents = nil
	}
	stop, err := r.herdr.Watch(r.ctx, r.opts.Workspace,
		func() {},
		r.onEventsLost,
		func(raw json.RawMessage) {
			r.busy.OnEvent(raw)
			// A face's shell exiting makes herdr close the pane and then the tab, and
			// /ping's scope silently shrinks with it. This is the signal that says so.
			var event struct {
				Event string `json:"event"`
			}
			if err := json.Unmarshal(raw, &event); err != nil {
				return
			}
			if kind := strings.ReplaceAll(event.Event, ".", "_"); repairEvents[kind] {
				r.requestReconcile(kind)
			}
		},
	)
	if err != nil {
		return err
	}
	r.stopEvents = stop
	r.busy.SetEventsConnected(true)
	return nil
}

func (r *Runtime) onEventsLost() {
	r.eventsMu.Lock()
	r.stopEvents = nil
	r.eventsMu.Unlock()
	r.busy.SetEventsConnected(false)

	// The stream drops when herdr dies, but also when it has not: reconnecting is the
	// cheap answer, and the reconcile behind it is the one that notices the difference.
	r.requestReconcile("events-lost")
	time.AfterFunc(retryInterval, func() {
		select {
		case <-r.ctx.Done():
			return
		default:
		}
		if err := r.openEvents(); err != nil {
			r.log(fmt.Sprintf("herdr event stream did not reopen: %v", err))
			r.onEventsLost()
		}
	})
}

// applyPersistence decides whether an ephemeral reading is final.
//
// The mount is documented to appear only at invocation time, never during initialization,
// so an ephemeral boot is a provisional reading rather than a verdict. Booting anyway keeps
// a shell-only session usable; latching the answer is what silently ran the whole session on
// the writable layer and lost it at idle timeout. Keep watching until the mount shows up,
// then re-run bootstrap on top of it. CODING_CUBE_ALLOW_EPHEMERAL=1 accepts ephemeral as
// final and stops the watch.
func (r *Runtime) applyPersistence() {
	durable := r.store.Mode() == "session"

	r.mu.Lock()
	switch {
	case durable:
		r.persistence = "session"
	case r.opts.AllowEphemeral:
		r.persistence = "ephemeral"
	default:
		r.persistence = "ephemeral-provisional"
	}
	persistence := r.persistence
	watching := r.mountWatching
	r.mu.Unlock()

	r.busy.SetPersistence(persistence)
	if durable || r.opts.AllowEphemeral || watching {
		return
	}

	r.mu.Lock()
	r.mountWatching = true
	r.mu.Unlock()
	r.log(fmt.Sprintf("no session storage at %s; running ephemeral and watching for the mount", r.opts.Mount))

	go r.everyUntilDone(r.opts.MountWatch, func() {
		if err := r.adoptMount(); err != nil {
			r.log(fmt.Sprintf("mount watch failed: %v", err))
		}
	})
}

func (r *Runtime) adoptMount() error {
	r.mu.Lock()
	skip := r.adopting || r.state != "ready"
	r.mu.Unlock()
	if skip || r.store.Mode() == "session" {
		return nil
	}

	r.mu.Lock()
	r.lastMountAt = time.Now()
	r.mu.Unlock()

	mounted := sessionstore.WaitForMount(r.opts.Mount, 0)
	if !(mounted.Present && mounted.Writable) {
		return nil
	}

	r.mu.Lock()
	r.adopting = true
	r.mountAdoption++
	attempts := r.mountAdoption
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.adopting = false
		r.mu.Unlock()
	}()

	r.log(fmt.Sprintf("session storage appeared at %s after %d earlier attempts; re-running bootstrap onto it",
		r.opts.Mount, attempts-1))

	// Restore moves $HOME's durable directories onto the mount underneath a running herdr,
	// and herdr reads session.json once at startup, so the server has to come down first.
	// Terminal ids are minted per server start, so loadFaces re-targets the grid and any
	// attached face reconnects.
	if err := r.herdr.StopServer(r.ctx, r.socket, herdrReadyTimeout); err != nil {
		r.log(fmt.Sprintf("herdr server stop failed: %v", err))
	}
	r.resetBootstrap()
	return r.Bootstrap()
}

// Shutdown flushes what it can. Nothing documents whether a container is signalled before
// its microVM is torn down, so this is a bonus flush on top of the two-second sync loop,
// not the persistence mechanism.
func (r *Runtime) Shutdown() {
	r.cancel()

	done := make(chan struct{})
	go func() {
		r.store.Flush()
		r.busy.Close()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
	}

	r.store.Stop()
	r.eventsMu.Lock()
	if r.stopEvents != nil {
		r.stopEvents()
		r.stopEvents = nil
	}
	r.eventsMu.Unlock()
	r.grid.CloseAll()
}

// NoteSessionExit is the grid's OnSessionExit hook. `herdr terminal attach <id>` exiting
// means that pane is gone, and it is the one signal for a dead face that costs nothing and
// arrives at once — herdr itself broadcasts no event for it. It only covers faces a browser
// is attached to; the sweep covers the rest.
func (r *Runtime) NoteSessionExit() { r.requestReconcile("face-detached") }
