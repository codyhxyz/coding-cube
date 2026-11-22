package sessionstore

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	schemaVersion = 1
	syncInterval  = 2 * time.Second
	// One ~110-byte line per gateway process. Compaction folds the oldest entries into a
	// single carry record so the ledger cannot grow without bound on a 1 GB mount, and it
	// happens by rename, which is atomic on NFSv4.
	ledgerMaxEntries  = 500
	ledgerKeepEntries = 100
)

// Directory symlinks survive a `write tmp; rename tmp target` inside them. File symlinks do
// not — the rename replaces the link with a regular file and persistence stops silently —
// so the small config files are copied instead.
var directories = [][2]string{
	{".claude", "home/.claude"},
	{".pi", "home/.pi"},
	{".ssh", "home/.ssh"},
	{".coding-cube", "home/.coding-cube"},
	{".config/herdr/plugins", "home/herdr/plugins"},
}

// The .config/herdr directory itself stays on the container filesystem: session storage
// does not support mknod, and herdr.sock lives there.
var files = [][2]string{
	{".config/herdr/config.toml", "home/herdr/config.toml"},
	{".config/herdr/session.json", "home/herdr/session.json"},
	{".gitconfig", "home/.gitconfig"},
	{".bash_history", "home/.bash_history"},
}

// processBootID is one id per gateway process, not per bootstrap attempt. The bootstrap
// re-runs on every retry and again when a late mount is adopted, and a boot counter that
// counts attempts is just as wrong as one that counts none.
var processBootID = newUUID()

type Link struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Action string `json:"action"`
	Error  string `json:"error,omitempty"`
}

type Boot struct {
	SchemaVersion int     `json:"schemaVersion"`
	Known         bool    `json:"known"`
	Reason        string  `json:"reason,omitempty"`
	BootID        string  `json:"bootId"`
	ImageDigest   *string `json:"imageDigest"`
	ImageChanged  bool    `json:"imageChanged"`
	FirstBoot     *bool   `json:"firstBoot"`
	FirstBootAt   *int64  `json:"firstBootAt"`
	LastBootAt    *int64  `json:"lastBootAt"`
	Boots         *int    `json:"boots"`
	Ledger        *struct {
		Path       string `json:"path"`
		Entries    int    `json:"entries"`
		Unreadable bool   `json:"unreadable"`
		Compacted  bool   `json:"compacted"`
	} `json:"ledger,omitempty"`
}

type Report struct {
	Mode  string      `json:"mode"`
	Mount MountReport `json:"mount"`
	Boot  Boot        `json:"boot"`
	Links []Link      `json:"links"`
	Work  *string     `json:"work"`
}

type Store struct {
	home        string
	mount       string
	seed        string
	imageDigest *string
	log         func(string)

	mu       sync.Mutex
	mode     string
	mountRep MountReport
	boot     Boot
	links    []Link

	syncStop chan struct{}
	syncing  sync.Mutex
}

type Options struct {
	Home        string
	Mount       string
	Seed        string
	ImageDigest string
	Log         func(string)
}

func New(opts Options) *Store {
	home := orDefault(opts.Home, orDefault(os.Getenv("HOME"), "/home/cube"))
	mount := orDefault(opts.Mount, orDefault(os.Getenv("CODING_CUBE_MOUNT"), "/mnt/workspace"))
	seed := orDefault(opts.Seed, orDefault(os.Getenv("CODING_CUBE_SEED"), "/opt/seed/home"))
	log := opts.Log
	if log == nil {
		log = func(string) {}
	}
	var digest *string
	if opts.ImageDigest != "" {
		digest = &opts.ImageDigest
	} else if env := os.Getenv("CODING_CUBE_IMAGE_DIGEST"); env != "" {
		digest = &env
	}

	return &Store{
		home: home, mount: mount, seed: seed, imageDigest: digest, log: log,
		mode:     "pending",
		mountRep: MountReport{Path: mount},
		// `Known: false` until a durable mount has actually been read. A default claiming
		// firstBoot=true and boots=0 from nothing is a confident lie where "no idea" is
		// the truth.
		boot: unknownBoot("no session storage has been read yet", digest),
	}
}

func unknownBoot(reason string, digest *string) Boot {
	return Boot{SchemaVersion: schemaVersion, Known: false, Reason: reason, BootID: processBootID, ImageDigest: digest}
}

func (s *Store) durable() bool {
	return s.mode == "session"
}

// StatePath is where the gateway's own state files live: on the mount when there is one,
// under /tmp when there is not.
func (s *Store) StatePath(name string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.durable() {
		return filepath.Join(s.mount, ".cube", name)
	}
	return filepath.Join("/tmp", "coding-cube", name)
}

func (s *Store) Report() Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reportLocked()
}

func (s *Store) reportLocked() Report {
	mount := s.mountRep
	mount.FirstBoot = s.boot.FirstBoot
	report := Report{Mode: s.mode, Mount: mount, Boot: s.boot, Links: s.links}
	if s.durable() {
		report.Work = pointer(filepath.Join(s.mount, "work"))
	}
	if report.Links == nil {
		report.Links = []Link{}
	}
	return report
}

func (s *Store) Mode() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.mode
}

// Restore points $HOME's durable directories at the mount, or takes them back when there
// is no mount.
func (s *Store) Restore(mounted MountReport) Report {
	s.mu.Lock()
	s.mountRep = mounted
	if mounted.Present && mounted.Writable {
		s.mode = "session"
	} else {
		s.mode = "ephemeral"
	}
	s.links = nil
	durable := s.durable()
	s.mu.Unlock()

	if !durable {
		s.restoreEphemeral()
		return s.Report()
	}
	s.restoreDurable()
	return s.Report()
}

// restoreEphemeral is a reported outcome, not a failure: everything still works, it just
// does not survive the microVM.
func (s *Store) restoreEphemeral() {
	s.mu.Lock()
	s.boot = unknownBoot(fmt.Sprintf("no durable mount at %s", s.mount), s.imageDigest)
	s.mu.Unlock()

	_ = os.MkdirAll(filepath.Join("/tmp", "coding-cube"), 0o755)

	// A boot that ran durably and then lost the mount leaves $HOME full of symlinks into
	// it. They dangle, MkdirAll on a dangling symlink is ENOENT, and every retry from then
	// on fails at the same place — so ephemeral mode takes the paths back rather than
	// writing through a link that goes nowhere.
	for _, pair := range directories {
		homePath := filepath.Join(s.home, pair[0])
		unlinkSymlink(homePath)
		_ = os.MkdirAll(homePath, 0o755)
	}
	for _, pair := range files {
		homePath := filepath.Join(s.home, pair[0])
		unlinkSymlink(homePath)
		_ = seedFile(homePath, filepath.Join(s.seed, pair[0]))
	}
}

func (s *Store) restoreDurable() {
	for _, name := range []string{".cube", "home", "home/herdr", "work"} {
		_ = os.MkdirAll(filepath.Join(s.mount, name), 0o755)
	}

	var links []Link
	for _, pair := range directories {
		homePath := filepath.Join(s.home, pair[0])
		mountPath := filepath.Join(s.mount, pair[1])
		action, err := linkDirectory(homePath, mountPath, filepath.Join(s.seed, pair[0]))
		if err != nil {
			s.log(fmt.Sprintf("session store could not link %s: %v", homePath, err))
			links = append(links, Link{From: homePath, To: mountPath, Action: "failed", Error: err.Error()})
			continue
		}
		links = append(links, Link{From: homePath, To: mountPath, Action: action})
	}

	for _, pair := range files {
		homePath := filepath.Join(s.home, pair[0])
		mountPath := filepath.Join(s.mount, pair[1])
		var err error
		if exists(mountPath) {
			err = copyFile(mountPath, homePath)
		} else if seeded := seedFile(homePath, filepath.Join(s.seed, pair[0])); seeded && exists(homePath) {
			err = copyFile(homePath, mountPath)
		}
		if err != nil {
			s.log(fmt.Sprintf("session store could not restore %s: %v", homePath, err))
		}
	}

	boot, err := s.recordBoot()
	if err != nil {
		// Losing the count is survivable; refusing to boot over it is not.
		s.log(fmt.Sprintf("session store could not record this boot: %v", err))
		boot = unknownBoot(fmt.Sprintf("boot ledger unavailable: %v", err), s.imageDigest)
	}

	s.mu.Lock()
	s.links = links
	s.boot = boot
	s.mu.Unlock()
}

type ledgerEntry struct {
	kind        string
	bootID      string
	boots       int
	at          int64
	imageDigest *string
}

type ledger struct {
	entries    []ledgerEntry
	unreadable bool
}

// recordBoot appends this boot to a ledger rather than rewriting a counter.
//
// The old bookkeeping was a whole-file read-modify-write of bootstrap.json whose reader
// swallowed every error into null — which the caller read as "never booted before".
// Measured: one unreadable read was enough to report boots=1 firstBoot=true on a microVM
// that provably replaced another AND to overwrite the real history with the fabricated one.
// That is exactly the failure mode session storage invites: NFS4 with acregmax=3600 and
// nocto serves hour-stale metadata and gives no close-to-open consistency, so a read that
// disagrees with the server is a normal event, not a corruption.
//
// An append cannot destroy what it cannot read: O_APPEND resolves the offset on the NFS
// server, so even a completely stale client view still lands its record after the real end
// of file. bootstrap.json stays as a human-readable summary, but it is derived, never
// authoritative.
func (s *Store) recordBoot() (Boot, error) {
	directory := filepath.Join(s.mount, ".cube")
	ledgerPath := filepath.Join(directory, "boots.ndjson")
	summaryPath := filepath.Join(directory, "bootstrap.json")
	if err := os.MkdirAll(directory, 0o755); err != nil {
		return Boot{}, err
	}

	entries := readLedger(ledgerPath)
	legacy, legacyUnreadable := readLegacy(summaryPath)
	now := time.Now().UnixMilli()

	// Idempotent per process: a bootstrap retry, or the second Restore a late mount
	// adoption performs, must not count as another boot.
	seen := false
	for _, entry := range entries.entries {
		if entry.kind == "boot" && entry.bootID == processBootID {
			seen = true
			break
		}
	}
	if !seen {
		// A fresh mount that already holds a legacy bootstrap.json carries its count
		// forward once, so upgrading does not reset anybody's history.
		if len(entries.entries) == 0 && legacy != nil && legacy.Boots > 0 {
			at := legacy.FirstBootAt
			if at == 0 {
				at = now
			}
			_ = appendLine(ledgerPath, map[string]any{"k": "carry", "boots": legacy.Boots, "firstBootAt": legacy.FirstBootAt, "at": now})
			entries.entries = append(entries.entries, ledgerEntry{kind: "carry", boots: legacy.Boots, at: at})
		}
		record := map[string]any{"k": "boot", "bootId": processBootID, "at": now}
		if s.imageDigest != nil {
			record["imageDigest"] = *s.imageDigest
		}
		if err := appendLine(ledgerPath, record); err != nil {
			return Boot{}, err
		}
		entries.entries = append(entries.entries, ledgerEntry{kind: "boot", bootID: processBootID, boots: 1, at: now, imageDigest: s.imageDigest})
	}

	boots := 0
	for _, entry := range entries.entries {
		boots += entry.boots
	}
	var previous *ledgerEntry
	for index := len(entries.entries) - 1; index >= 0; index-- {
		if entries.entries[index].kind == "boot" && entries.entries[index].bootID != processBootID {
			previous = &entries.entries[index]
			break
		}
	}

	firstBootAt := now
	if len(entries.entries) > 0 && entries.entries[0].at != 0 {
		firstBootAt = entries.entries[0].at
	}
	// Only a ledger we could read end to end can prove nothing came before.
	firstBoot := boots == 1 && !entries.unreadable && !legacyUnreadable
	// A changed digest means the runtime version moved, and a version update provisions a
	// fresh filesystem — so anything we expected to find is gone.
	imageChanged := previous != nil && s.imageDigest != nil &&
		(previous.imageDigest == nil || *previous.imageDigest != *s.imageDigest)

	next := Boot{
		SchemaVersion: schemaVersion,
		Known:         true,
		BootID:        processBootID,
		ImageDigest:   s.imageDigest,
		FirstBootAt:   &firstBootAt,
		LastBootAt:    &now,
		Boots:         &boots,
		FirstBoot:     &firstBoot,
		ImageChanged:  imageChanged,
	}
	next.Ledger = &struct {
		Path       string `json:"path"`
		Entries    int    `json:"entries"`
		Unreadable bool   `json:"unreadable"`
		Compacted  bool   `json:"compacted"`
	}{Path: ledgerPath, Entries: len(entries.entries), Unreadable: entries.unreadable}

	if len(entries.entries) > ledgerMaxEntries && !entries.unreadable {
		next.Ledger.Compacted = compactLedger(ledgerPath, entries.entries, boots)
	}

	// Derived, and deliberately last: if this write is lost the ledger is still the truth,
	// which is the whole point of not depending on it.
	if body, err := json.MarshalIndent(next, "", "  "); err == nil {
		if err := os.WriteFile(summaryPath, append(body, '\n'), 0o644); err != nil {
			s.log(fmt.Sprintf("session store could not update %s: %v", summaryPath, err))
		}
	}
	return next, nil
}

type legacySummary struct {
	Boots       int    `json:"boots"`
	FirstBootAt int64  `json:"firstBootAt"`
	ImageDigest string `json:"imageDigest"`
}

// readLegacy distinguishes "absent" from "there but unreadable". Collapsing them into null
// is what let a single bad read declare a first boot.
func readLegacy(path string) (*legacySummary, bool) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, !errors.Is(err, os.ErrNotExist)
	}
	var value legacySummary
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, true
	}
	return &value, false
}

func readLedger(path string) ledger {
	result := ledger{}
	raw, err := os.ReadFile(path)
	if err != nil {
		result.unreadable = !errors.Is(err, os.ErrNotExist)
		return result
	}
	for line := range strings.SplitSeq(string(raw), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var record struct {
			K           string  `json:"k"`
			Boots       *int    `json:"boots"`
			BootID      string  `json:"bootId"`
			At          int64   `json:"at"`
			FirstBootAt int64   `json:"firstBootAt"`
			ImageDigest *string `json:"imageDigest"`
		}
		if err := json.Unmarshal([]byte(line), &record); err != nil {
			// A torn tail costs one boot, where a torn whole-file record cost all of them.
			// Note it so firstBoot cannot be claimed off an incomplete read.
			result.unreadable = true
			continue
		}
		switch record.K {
		case "carry":
			at := record.FirstBootAt
			if at == 0 {
				at = record.At
			}
			boots := 0
			if record.Boots != nil {
				boots = *record.Boots
			}
			result.entries = append(result.entries, ledgerEntry{kind: "carry", boots: boots, at: at, imageDigest: record.ImageDigest})
		case "boot":
			result.entries = append(result.entries, ledgerEntry{kind: "boot", bootID: record.BootID, boots: 1, at: record.At, imageDigest: record.ImageDigest})
		default:
			result.unreadable = true
		}
	}
	return result
}

// appendLine is O_APPEND, one write, one line. The offset is resolved by the NFS server, so
// a client holding an hour-stale view of the file still lands after the real end.
func appendLine(path string, record map[string]any) error {
	body, err := json.Marshal(record)
	if err != nil {
		return err
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer file.Close()
	_, err = file.Write(append(body, '\n'))
	return err
}

func compactLedger(path string, entries []ledgerEntry, boots int) bool {
	var keep []ledgerEntry
	for _, entry := range entries {
		if entry.kind == "boot" {
			keep = append(keep, entry)
		}
	}
	if len(keep) > ledgerKeepEntries {
		keep = keep[len(keep)-ledgerKeepEntries:]
	}
	firstAt := time.Now().UnixMilli()
	if len(entries) > 0 && entries[0].at != 0 {
		firstAt = entries[0].at
	}

	lines := []string{mustJSON(map[string]any{
		"k": "carry", "boots": boots - len(keep), "firstBootAt": firstAt, "at": time.Now().UnixMilli(),
	})}
	for _, entry := range keep {
		record := map[string]any{"k": "boot", "bootId": entry.bootID, "at": entry.at}
		if entry.imageDigest != nil {
			record["imageDigest"] = *entry.imageDigest
		}
		lines = append(lines, mustJSON(record))
	}

	temporary := fmt.Sprintf("%s.compact-%d", path, os.Getpid())
	if err := os.WriteFile(temporary, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		_ = os.Remove(temporary)
		return false
	}
	// rename is atomic on NFSv4, so an interrupted compaction can never leave a
	// half-written ledger where the whole history used to be.
	if err := os.Rename(temporary, path); err != nil {
		_ = os.Remove(temporary)
		return false
	}
	return true
}

func mustJSON(value any) string {
	body, _ := json.Marshal(value)
	return string(body)
}

// AppendLog writes one line to the boot log.
func (s *Store) AppendLog(line string) {
	target := s.StatePath("boot.log")
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		s.log(fmt.Sprintf("session store could not append to %s: %v", target, err))
		return
	}
	file, err := os.OpenFile(target, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		s.log(fmt.Sprintf("session store could not append to %s: %v", target, err))
		return
	}
	defer file.Close()
	if _, err := file.WriteString(line + "\n"); err != nil {
		s.log(fmt.Sprintf("session store could not append to %s: %v", target, err))
	}
}

// StartSyncLoop copies the small config files between $HOME and the mount.
//
// Nothing documents whether the container gets a SIGTERM before the microVM is torn down,
// so the only safe design is to keep the loss window short.
func (s *Store) StartSyncLoop() {
	s.mu.Lock()
	if s.syncStop != nil || !s.durable() {
		s.mu.Unlock()
		return
	}
	stop := make(chan struct{})
	s.syncStop = stop
	s.mu.Unlock()

	go func() {
		ticker := time.NewTicker(syncInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				s.syncPass()
			case <-stop:
				return
			}
		}
	}()
}

func (s *Store) Flush() { s.syncPass() }

func (s *Store) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.syncStop != nil {
		close(s.syncStop)
		s.syncStop = nil
	}
}

func (s *Store) syncPass() {
	if s.Mode() != "session" {
		return
	}
	s.syncing.Lock()
	defer s.syncing.Unlock()

	for _, pair := range files {
		homePath := filepath.Join(s.home, pair[0])
		mountPath := filepath.Join(s.mount, pair[1])
		homeInfo, homeErr := os.Stat(homePath)
		mountInfo, mountErr := os.Stat(mountPath)

		var err error
		switch {
		case homeErr == nil && (mountErr != nil || homeInfo.ModTime().After(mountInfo.ModTime())):
			err = copyFile(homePath, mountPath)
		case mountErr == nil && (homeErr != nil || mountInfo.ModTime().After(homeInfo.ModTime())):
			err = copyFile(mountPath, homePath)
		}
		if err != nil {
			s.log(fmt.Sprintf("session store sync failed: %v", err))
		}
	}
}

func linkDirectory(homePath, mountPath, seedPath string) (string, error) {
	current, currentErr := os.Lstat(homePath)
	isSymlink := currentErr == nil && current.Mode()&os.ModeSymlink != 0
	if isSymlink {
		_ = os.Remove(homePath)
	}

	action := "linked"
	if !exists(mountPath) {
		if err := os.MkdirAll(filepath.Dir(mountPath), 0o755); err != nil {
			return "", err
		}
		source := ""
		if exists(seedPath) {
			source = seedPath
		} else if currentErr == nil && current.IsDir() {
			source = homePath
		}
		if source != "" {
			if err := copyTree(source, mountPath); err != nil {
				return "", err
			}
			action = "seeded"
		} else {
			if err := os.MkdirAll(mountPath, 0o755); err != nil {
				return "", err
			}
			action = "created"
		}
	}

	if currentErr == nil && !isSymlink {
		if err := os.RemoveAll(homePath); err != nil {
			return "", err
		}
	}
	if err := os.MkdirAll(filepath.Dir(homePath), 0o755); err != nil {
		return "", err
	}
	if err := os.Symlink(mountPath, homePath); err != nil {
		return "", err
	}
	return action, nil
}

// copyTree copies exactly the three kinds of entry session storage can hold: it supports no
// device files, FIFOs or sockets, and no hard links.
func copyTree(source, destination string) error {
	info, err := os.Lstat(source)
	if err != nil {
		return err
	}
	switch {
	case info.Mode()&os.ModeSymlink != 0:
		target, err := os.Readlink(source)
		if err != nil {
			return err
		}
		return os.Symlink(target, destination)
	case info.IsDir():
		if err := os.MkdirAll(destination, info.Mode().Perm()); err != nil {
			return err
		}
		entries, err := os.ReadDir(source)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if err := copyTree(filepath.Join(source, entry.Name()), filepath.Join(destination, entry.Name())); err != nil {
				return err
			}
		}
		return nil
	case info.Mode().IsRegular():
		return copyFile(source, destination)
	}
	return nil
}

func copyFile(source, destination string) error {
	info, err := os.Stat(source)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(destination, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Chmod(destination, info.Mode().Perm()); err != nil {
		return err
	}
	// Carrying the mtime across is what stops the two-second loop from copying the same
	// file back and forth forever.
	return os.Chtimes(destination, time.Now(), info.ModTime())
}

func unlinkSymlink(target string) {
	if info, err := os.Lstat(target); err == nil && info.Mode()&os.ModeSymlink != 0 {
		_ = os.Remove(target)
	}
}

func seedFile(homePath, seedPath string) bool {
	if exists(homePath) || !exists(seedPath) {
		return false
	}
	return copyFile(seedPath, homePath) == nil
}

func exists(target string) bool {
	_, err := os.Lstat(target)
	return err == nil
}

func orDefault(value, fallback string) string {
	if value == "" {
		return fallback
	}
	return value
}

func newUUID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("boot-%d", time.Now().UnixNano())
	}
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	hexed := hex.EncodeToString(buf)
	return strings.Join([]string{hexed[0:8], hexed[8:12], hexed[12:16], hexed[16:20], hexed[20:32]}, "-")
}
