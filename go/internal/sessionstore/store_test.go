package sessionstore

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func durableStore(t *testing.T, mount string) *Store {
	t.Helper()
	return New(Options{
		Home: t.TempDir(), Mount: mount, Seed: t.TempDir(),
		Log: func(line string) { t.Logf("store: %s", line) },
	})
}

// mountedReport fakes a present, writable mount so Restore takes the durable path without
// needing a real filesystem mount inside the test.
func mountedReport(mount string) MountReport {
	return MountReport{Path: mount, Present: true, Writable: true, Directory: true}
}

func TestRestoreLinksHomeOntoTheMount(t *testing.T) {
	mount := t.TempDir()
	store := durableStore(t, mount)
	report := store.Restore(mountedReport(mount))

	if report.Mode != "session" {
		t.Fatalf("mode = %q, want session", report.Mode)
	}
	if report.Work == nil || *report.Work != filepath.Join(mount, "work") {
		t.Fatalf("work = %v", report.Work)
	}

	// Directory symlinks survive a write-then-rename inside them, which is why the
	// directories are linked rather than copied.
	linked := 0
	for _, link := range report.Links {
		if link.Action == "failed" {
			t.Fatalf("link failed: %+v", link)
		}
		info, err := os.Lstat(link.From)
		if err != nil {
			t.Fatalf("%s: %v", link.From, err)
		}
		if info.Mode()&os.ModeSymlink == 0 {
			t.Fatalf("%s is not a symlink", link.From)
		}
		linked++
	}
	if linked != len(directories) {
		t.Fatalf("linked %d of %d directories", linked, len(directories))
	}
}

// Ephemeral is a reported outcome, not a failure: everything still works, it just does not
// survive the microVM.
func TestEphemeralIsReportedNotFatal(t *testing.T) {
	mount := filepath.Join(t.TempDir(), "absent")
	store := durableStore(t, mount)
	report := store.Restore(MountReport{Path: mount})

	if report.Mode != "ephemeral" {
		t.Fatalf("mode = %q, want ephemeral", report.Mode)
	}
	if report.Boot.Known {
		t.Fatal("an ephemeral boot cannot know its history")
	}
	if report.Work != nil {
		t.Fatalf("work = %v, want nil without a mount", report.Work)
	}
	if !strings.HasPrefix(store.StatePath("x"), "/tmp/") {
		t.Fatalf("state path = %q, want /tmp", store.StatePath("x"))
	}
}

// A boot that ran durably and then lost the mount leaves $HOME full of dangling symlinks.
// MkdirAll on a dangling symlink is ENOENT, and every retry then fails at the same place.
func TestEphemeralTakesBackDanglingSymlinks(t *testing.T) {
	mount := t.TempDir()
	home := t.TempDir()
	store := New(Options{Home: home, Mount: mount, Seed: t.TempDir(), Log: func(string) {}})
	store.Restore(mountedReport(mount))

	// The mount goes away underneath it.
	if err := os.RemoveAll(mount); err != nil {
		t.Fatal(err)
	}
	report := store.Restore(MountReport{Path: mount})
	if report.Mode != "ephemeral" {
		t.Fatalf("mode = %q", report.Mode)
	}

	for _, pair := range directories {
		path := filepath.Join(home, pair[0])
		info, err := os.Lstat(path)
		if err != nil {
			t.Fatalf("%s was not taken back: %v", path, err)
		}
		if info.Mode()&os.ModeSymlink != 0 {
			t.Fatalf("%s is still a dangling symlink", path)
		}
		if !info.IsDir() {
			t.Fatalf("%s is not a directory", path)
		}
	}
}

func TestBootLedgerCountsAcrossMicroVMs(t *testing.T) {
	mount := t.TempDir()

	first := durableStore(t, mount)
	report := first.Restore(mountedReport(mount))
	if !report.Boot.Known || report.Boot.Boots == nil || *report.Boot.Boots != 1 {
		t.Fatalf("first boot = %+v", report.Boot)
	}
	if report.Boot.FirstBoot == nil || !*report.Boot.FirstBoot {
		t.Fatal("the first boot on a clean mount must report firstBoot")
	}

	// A second microVM over the same storage is boot two, and is not a first boot.
	second := durableStore(t, mount)
	// Each process has its own boot id; the test doubles share one, so give the second a
	// distinct identity the way a new process would.
	processBootID = newUUID()
	report = second.Restore(mountedReport(mount))
	if report.Boot.Boots == nil || *report.Boot.Boots != 2 {
		t.Fatalf("second boot = %+v", report.Boot)
	}
	if report.Boot.FirstBoot == nil || *report.Boot.FirstBoot {
		t.Fatal("the second boot must not report firstBoot")
	}
}

// Idempotent per process: a bootstrap retry, or the second Restore a late mount adoption
// performs, must not count as another boot.
func TestRestoreTwiceInOneProcessCountsOnce(t *testing.T) {
	mount := t.TempDir()
	store := durableStore(t, mount)

	store.Restore(mountedReport(mount))
	report := store.Restore(mountedReport(mount))
	if report.Boot.Boots == nil || *report.Boot.Boots != 1 {
		t.Fatalf("boots = %v, want 1 for two restores in one process", report.Boot.Boots)
	}
}

// The failure this design exists to prevent: one unreadable read used to be enough to
// report boots=1 firstBoot=true on a microVM that provably replaced another, AND to
// overwrite the real history with the fabricated one.
func TestATornLedgerLineCannotClaimFirstBoot(t *testing.T) {
	mount := t.TempDir()
	directory := filepath.Join(mount, ".cube")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		t.Fatal(err)
	}
	// A torn tail: one good record, then a half-written one.
	body := `{"k":"boot","bootId":"older-vm","at":1000}` + "\n" + `{"k":"boot","bootI` + "\n"
	if err := os.WriteFile(filepath.Join(directory, "boots.ndjson"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}

	processBootID = newUUID()
	report := durableStore(t, mount).Restore(mountedReport(mount))
	if report.Boot.FirstBoot == nil || *report.Boot.FirstBoot {
		t.Fatal("a torn ledger must not be able to claim a first boot")
	}
	// The earlier boot survived: an append cannot destroy what it cannot read.
	if report.Boot.Boots == nil || *report.Boot.Boots < 2 {
		t.Fatalf("boots = %v, want the earlier boot preserved", report.Boot.Boots)
	}
	if report.Boot.Ledger == nil || !report.Boot.Ledger.Unreadable {
		t.Fatal("the torn line should be reported as unreadable")
	}
}

// A fresh ledger over a legacy bootstrap.json carries its count forward once, so upgrading
// does not reset anybody's history.
func TestLegacySummaryIsCarriedForwardOnce(t *testing.T) {
	mount := t.TempDir()
	directory := filepath.Join(mount, ".cube")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		t.Fatal(err)
	}
	legacy := map[string]any{"boots": 7, "firstBootAt": 1234, "imageDigest": "sha256:old"}
	body, _ := json.Marshal(legacy)
	if err := os.WriteFile(filepath.Join(directory, "bootstrap.json"), body, 0o644); err != nil {
		t.Fatal(err)
	}

	processBootID = newUUID()
	report := durableStore(t, mount).Restore(mountedReport(mount))
	if report.Boot.Boots == nil || *report.Boot.Boots != 8 {
		t.Fatalf("boots = %v, want 7 carried + 1", report.Boot.Boots)
	}
	if report.Boot.FirstBoot == nil || *report.Boot.FirstBoot {
		t.Fatal("carrying a legacy count forward is not a first boot")
	}
}

// A changed digest means the runtime version moved, and a version update provisions a fresh
// filesystem — so anything we expected to find is gone.
func TestImageChangeIsDetected(t *testing.T) {
	mount := t.TempDir()

	processBootID = newUUID()
	New(Options{Home: t.TempDir(), Mount: mount, Seed: t.TempDir(), ImageDigest: "sha256:aaa", Log: func(string) {}}).
		Restore(mountedReport(mount))

	processBootID = newUUID()
	report := New(Options{Home: t.TempDir(), Mount: mount, Seed: t.TempDir(), ImageDigest: "sha256:bbb", Log: func(string) {}}).
		Restore(mountedReport(mount))

	if !report.Boot.ImageChanged {
		t.Fatalf("a changed digest was not detected: %+v", report.Boot)
	}
}

// The two-second loop must not copy the same file back and forth forever; carrying the
// mtime across is what stops it.
func TestSyncCarriesMtimeSoItSettles(t *testing.T) {
	mount := t.TempDir()
	home := t.TempDir()
	store := New(Options{Home: home, Mount: mount, Seed: t.TempDir(), Log: func(string) {}})
	store.Restore(mountedReport(mount))

	gitconfig := filepath.Join(home, ".gitconfig")
	if err := os.WriteFile(gitconfig, []byte("[user]\n\tname = Test\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	store.Flush()

	mirrored := filepath.Join(mount, "home", ".gitconfig")
	before, err := os.Stat(mirrored)
	if err != nil {
		t.Fatalf("the file was not mirrored: %v", err)
	}

	time.Sleep(10 * time.Millisecond)
	store.Flush()
	after, err := os.Stat(mirrored)
	if err != nil {
		t.Fatal(err)
	}
	if !before.ModTime().Equal(after.ModTime()) {
		t.Fatal("a second sync pass rewrote an unchanged file")
	}
}

func TestLedgerCompactionPreservesTheCount(t *testing.T) {
	mount := t.TempDir()
	directory := filepath.Join(mount, ".cube")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		t.Fatal(err)
	}
	var lines []string
	for index := range ledgerMaxEntries + 10 {
		lines = append(lines, mustJSON(map[string]any{"k": "boot", "bootId": fmt.Sprintf("vm-%d", index), "at": index}))
	}
	path := filepath.Join(directory, "boots.ndjson")
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	processBootID = newUUID()
	report := durableStore(t, mount).Restore(mountedReport(mount))
	want := ledgerMaxEntries + 10 + 1
	if report.Boot.Boots == nil || *report.Boot.Boots != want {
		t.Fatalf("boots = %v, want %d", derefInt(report.Boot.Boots), want)
	}
	if report.Boot.Ledger == nil || !report.Boot.Ledger.Compacted {
		t.Fatal("the ledger should have compacted")
	}

	// After compaction the count still reads back the same.
	processBootID = newUUID()
	next := durableStore(t, mount).Restore(mountedReport(mount))
	if next.Boot.Boots == nil || *next.Boot.Boots != want+1 {
		t.Fatalf("boots after compaction = %v, want %d", derefInt(next.Boot.Boots), want+1)
	}
}

// Existence is not evidence: a plain directory on the writable layer is not session storage.
func TestAPlainDirectoryIsNotAMount(t *testing.T) {
	path := filepath.Join(t.TempDir(), "not-a-mount")
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
	report := WaitForMount(path, 0)
	if report.Present {
		t.Fatal("a plain directory was reported as a mount")
	}
	if !report.Directory {
		t.Fatal("it is still a directory, and the report should say so")
	}
	if report.Reason == nil || !strings.Contains(*report.Reason, "not a mount") {
		t.Fatalf("reason = %v", report.Reason)
	}
}

func TestAbsentMountIsReportedNotFatal(t *testing.T) {
	report := WaitForMount(filepath.Join(t.TempDir(), "nothing-here"), 0)
	if report.Present || report.Directory {
		t.Fatalf("report = %+v", report)
	}
	if report.Reason == nil || !strings.Contains(*report.Reason, "no mount at") {
		t.Fatalf("reason = %v", report.Reason)
	}
}

func derefInt(value *int) any {
	if value == nil {
		return nil
	}
	return *value
}
