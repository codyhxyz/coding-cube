package busy

import (
	"fmt"
	"os"
	"testing"
	"time"
)

func snapshotWith(statuses map[string]string) func() ([]byte, error) {
	return func() ([]byte, error) {
		panes := ""
		for paneID, status := range statuses {
			if panes != "" {
				panes += ","
			}
			panes += fmt.Sprintf(`{"pane_id":%q,"agent_status":%q,"agent":{"agent":"claude"}}`, paneID, status)
		}
		return []byte(fmt.Sprintf(`{"result":{"snapshot":{"agents":[],"panes":[%s]}}}`, panes)), nil
	}
}

// ready is the state a booted cube is in: past the boot latch, events connected, seeded.
func ready(t *testing.T, statuses map[string]string) *Tracker {
	t.Helper()
	tracker := New(snapshotWith(statuses), func(string) {})
	scope := make([]string, 0, len(statuses))
	for paneID := range statuses {
		scope = append(scope, paneID)
	}
	tracker.SetPaneIDs(scope)
	tracker.SetReady(true)
	tracker.SetEventsConnected(true)
	if err := tracker.Seed(); err != nil {
		t.Fatalf("Seed: %v", err)
	}
	return tracker
}

// Verified against the real linux/arm64 binary: only `working` is busy.
func TestPaneBusyOnlyCountsWorking(t *testing.T) {
	if !PaneBusy("working") {
		t.Fatal("working must be busy")
	}
	// `blocked` is an agent waiting on the human, which is exactly when sleeping is
	// correct, and a fresh pane reports `unknown`, so treating that as busy would mean a
	// new workspace never sleeps at all.
	for _, status := range []string{"idle", "blocked", "done", "unknown", ""} {
		if PaneBusy(status) {
			t.Fatalf("%q must not be busy", status)
		}
	}
}

func TestIdlePanesReportHealthy(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle", "p2": "done"})
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("status = %s, want Healthy", status.Status)
	}
}

func TestAWorkingPaneHoldsTheMicroVMAwake(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle", "p2": "working"})
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("status = %s, want HealthyBusy", status.Status)
	}
}

// A cube that has not finished booting is busy, but only for a bounded window: a bootstrap
// that never succeeds must not hold HealthyBusy to maxLifetime.
func TestBootingIsBusyButBounded(t *testing.T) {
	tracker := New(snapshotWith(map[string]string{"p1": "idle"}), func(string) {})
	tracker.SetPaneIDs([]string{"p1"})
	tracker.SetEventsConnected(true)
	if err := tracker.Seed(); err != nil {
		t.Fatal(err)
	}
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a booting cube should be busy, got %s", status.Status)
	}

	// Wind the clock past the give-up window.
	tracker.mu.Lock()
	tracker.notReadyAt = time.Now().Add(-giveUpAfter - time.Second)
	tracker.mu.Unlock()
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("a cube stuck booting past the give-up window must be allowed to sleep, got %s", status.Status)
	}
}

// Herdr sees agents, not people. A human in vim registers as idle panes, and the microVM
// would be destroyed with the WebSockets still attached.
func TestAnActiveShellHoldsTheMicroVMAwake(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})

	// Attached but silent is not enough on its own — that is the never-sleep bug from the
	// other end, where an open browser tab pins the machine forever.
	tracker.SetAttachedShells(1)
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("an attached but silent shell must not hold the cube awake, got %s", status.Status)
	}

	tracker.NoteShellOutput()
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a shell producing output must hold the cube awake, got %s", status.Status)
	}

	// A face whose tab is closed stops holding the machine open as soon as the count drops.
	tracker.SetAttachedShells(0)
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("a detached shell must release the cube, got %s", status.Status)
	}
}

func TestHoldAndInvocationKeepTheCubeBusy(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})

	tracker.Hold(30)
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a hold must keep the cube busy, got %s", status.Status)
	}
	tracker.Hold(0)
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("an expired hold must release the cube, got %s", status.Status)
	}

	tracker.BeginInvocation()
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("an in-flight invocation must keep the cube busy, got %s", status.Status)
	}
	tracker.EndInvocation()
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("a finished invocation must release the cube, got %s", status.Status)
	}
}

// The single most expensive bug this file guards: time_of_last_update advancing on every
// ping tells AgentCore the session is changing continuously, and the idle timeout then
// never fires.
func TestTimestampOnlyMovesWhenTheAnswerFlips(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})

	first := tracker.Status()
	time.Sleep(1100 * time.Millisecond)
	second := tracker.Status()
	if first.TimeOfLastUpdate != second.TimeOfLastUpdate {
		t.Fatalf("an unchanged status moved its timestamp: %d then %d", first.TimeOfLastUpdate, second.TimeOfLastUpdate)
	}

	tracker.SetAttachedShells(1)
	tracker.NoteShellOutput()
	flipped := tracker.Status()
	if flipped.Status != "HealthyBusy" || flipped.TimeOfLastUpdate == first.TimeOfLastUpdate {
		t.Fatalf("a real flip must move the timestamp: %+v vs %+v", first, flipped)
	}
}

// A stale cache is a degraded reading, not a state change: it holds HealthyBusy but must
// never move `since`.
func TestStaleHoldsBusyWithoutMovingTheTimestamp(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})
	baseline := tracker.Status()

	tracker.mu.Lock()
	tracker.eventsConnected = false
	tracker.seededAt = time.Now().Add(-staleAfter - time.Second)
	// Keep it inside the give-up window so 'stale' is the reason, not 'unrecoverable'.
	tracker.notReadyAt = time.Time{}
	tracker.mu.Unlock()

	stale := tracker.Status()
	if stale.Status != "HealthyBusy" {
		t.Fatalf("a stale cache must hold busy, got %s", stale.Status)
	}
	if stale.TimeOfLastUpdate != baseline.TimeOfLastUpdate {
		t.Fatal("a stale reading moved the timestamp")
	}
}

// Past the give-up window a cube that cannot answer must be allowed to sleep; the human
// loses a wake-up, not their work.
func TestAnUnrecoverableCubeIsAllowedToSleep(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})
	tracker.mu.Lock()
	tracker.eventsConnected = false
	tracker.seededAt = time.Now().Add(-giveUpAfter - time.Second)
	tracker.mu.Unlock()

	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("an unrecoverable cube must sleep, got %s", status.Status)
	}
}

// Confirmed-dead herdr gives up sooner: there is nothing left to wait for.
func TestConfirmedDeadHerdrGivesUpSooner(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})
	tracker.mu.Lock()
	tracker.eventsConnected = false
	// Stale, but well inside the ordinary give-up window.
	tracker.seededAt = time.Now().Add(-staleAfter - time.Second)
	tracker.mu.Unlock()
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a merely stale cube should still hold busy, got %s", status.Status)
	}

	tracker.SetHerdrAlive(false)
	tracker.mu.Lock()
	tracker.herdrDownAt = time.Now().Add(-herdrDownGiveUpAfter - time.Second)
	tracker.mu.Unlock()
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("a confirmed-dead herdr past its shorter window must sleep, got %s", status.Status)
	}
}

// Measured on herdr 0.8.0: a broadcast event arrives underscored but a per-pane
// subscription echoes the dotted spelling back. Matching one silently drops every status
// change.
func TestBothEventSpellingsAreAccepted(t *testing.T) {
	for _, spelling := range []string{"pane.agent_status_changed", "pane_agent_status_changed"} {
		tracker := ready(t, map[string]string{"p1": "idle"})
		tracker.OnEvent([]byte(fmt.Sprintf(`{"event":%q,"data":{"pane_id":"p1","agent_status":"working"}}`, spelling)))
		if status := tracker.Status(); status.Status != "HealthyBusy" {
			t.Fatalf("%s was dropped: status = %s", spelling, status.Status)
		}
	}
}

// An event that omits `agent` must not erase what the last full snapshot knew.
func TestAnEventWithoutAgentPreservesWhatTheSeedKnew(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})
	tracker.mu.Lock()
	seeded := tracker.panes["p1"].HasAgent
	tracker.mu.Unlock()
	if !seeded {
		t.Fatal("the seed should have recorded an agent on p1")
	}

	tracker.OnEvent([]byte(`{"event":"pane.agent_status_changed","data":{"pane_id":"p1","agent_status":"done"}}`))
	tracker.mu.Lock()
	defer tracker.mu.Unlock()
	if !tracker.panes["p1"].HasAgent {
		t.Fatal("an event without `agent` erased what the snapshot knew")
	}
	if tracker.panes["p1"].Status != "done" {
		t.Fatalf("status = %q, want done", tracker.panes["p1"].Status)
	}
}

// An unrecognised status must not overwrite a known one.
func TestAnUnknownStatusDoesNotClobber(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "working"})
	tracker.OnEvent([]byte(`{"event":"pane.agent_status_changed","data":{"pane_id":"p1","agent_status":"nonsense"}}`))
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a nonsense status clobbered a working pane: %s", status.Status)
	}
}

// The scope is every pane that EXISTS, so shrinking the cube cannot sleep a machine out
// from under an agent in a hidden face.
func TestHiddenPanesStillHoldTheCubeAwake(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle", "p9": "working"})
	if status := tracker.Status(); status.Status != "HealthyBusy" {
		t.Fatalf("a working hidden pane must hold the cube awake, got %s", status.Status)
	}
	// Narrowing the reported scope to the rendered faces is what would lose it.
	tracker.SetPaneIDs([]string{"p1"})
	if status := tracker.Status(); status.Status != "Healthy" {
		t.Fatalf("scope really is what decides: %s", status.Status)
	}
}

func TestReportCarriesTheDiagnostics(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "working"})
	report := tracker.Report()
	if report["busy"] != true || report["reason"] != "pane" {
		t.Fatalf("report = %v", report)
	}
	if report["ready"] != true || report["eventsConnected"] != true {
		t.Fatalf("report = %v", report)
	}
	panes, ok := report["panes"].(map[string]PaneReport)
	if !ok || !panes["p1"].Busy {
		t.Fatalf("panes = %v", report["panes"])
	}
}

func TestTracePathWritesNdjson(t *testing.T) {
	tracker := ready(t, map[string]string{"p1": "idle"})
	path := t.TempDir() + "/ping-trace.ndjson"
	tracker.SetTracePath(path)

	tracker.OnEvent([]byte(`{"event":"pane.agent_status_changed","data":{"pane_id":"p1","agent_status":"working"}}`))
	tracker.Close()

	raw, err := readFile(path)
	if err != nil {
		t.Fatalf("reading the trace: %v", err)
	}
	if len(raw) == 0 {
		t.Fatal("the trace is empty")
	}
}

func readFile(path string) ([]byte, error) { return os.ReadFile(path) }
