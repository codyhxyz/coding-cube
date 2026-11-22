// Package sessionstore is the Go port of src/server/session-store.js.
//
// It decides whether this microVM has durable session storage, moves the durable parts of
// $HOME onto it, and keeps an append-only boot ledger that a stale NFS read cannot destroy.
package sessionstore

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const mountPollInterval = 250 * time.Millisecond

// MountReport is what waiting on the mount concluded.
type MountReport struct {
	Path      string  `json:"path"`
	Present   bool    `json:"present"`
	Writable  bool    `json:"writable"`
	Directory bool    `json:"directory"`
	Device    *string `json:"device"`
	WaitedMs  int64   `json:"waitedMs"`
	Reason    *string `json:"reason"`
	FirstBoot *bool   `json:"firstBoot,omitempty"`
}

// WaitForMount polls until session storage appears, or the timeout expires.
//
// AWS documents that "the mounted path is available only at the time of agent invocation,
// not during initialization" — so a timeout is reported, never fatal.
func WaitForMount(mountPath string, timeout time.Duration) MountReport {
	startedAt := time.Now()
	result := MountReport{Path: mountPath}

	for {
		observed := observeMount(mountPath)
		result.Directory = observed.directory
		result.Device = observed.device

		if observed.mounted {
			result.Present = true
			probe := filepath.Join(mountPath, ".cube")
			if err := os.MkdirAll(probe, 0o755); err != nil {
				result.Reason = pointer(err.Error())
			} else if err := os.WriteFile(filepath.Join(probe, ".writable"),
				[]byte(fmt.Sprint(time.Now().UnixMilli())), 0o644); err != nil {
				result.Reason = pointer(err.Error())
			} else {
				result.Writable = true
			}
			result.WaitedMs = time.Since(startedAt).Milliseconds()
			return result
		}

		if time.Since(startedAt) >= timeout {
			result.WaitedMs = time.Since(startedAt).Milliseconds()
			if observed.directory {
				result.Reason = pointer(fmt.Sprintf(
					"%s is a directory on the container filesystem, not a mount, after %dms",
					mountPath, result.WaitedMs))
			} else {
				result.Reason = pointer(fmt.Sprintf("no mount at %s after %dms", mountPath, result.WaitedMs))
			}
			return result
		}
		time.Sleep(mountPollInterval)
	}
}

type observation struct {
	directory bool
	mounted   bool
	device    *string
}

// observeMount decides on st_dev against / and on /proc/mounts.
//
// Existence is not evidence: anything that mkdir -p's the mount path while the mount is
// absent — the gateway's own workdir step used to — leaves a directory on the writable
// layer that an IsDir() check reports as session storage, and every persistence
// measurement after that is a lie. A mount is a distinct filesystem, and the mount table
// also catches a bind mount that shares the root device.
func observeMount(mountPath string) observation {
	info, err := os.Stat(mountPath)
	if err != nil || !info.IsDir() {
		return observation{}
	}
	device := deviceOf(info)
	result := observation{directory: true, device: device}

	if root, err := os.Stat("/"); err == nil {
		rootDevice := deviceOf(root)
		if device != nil && rootDevice != nil && *device != *rootDevice {
			result.mounted = true
			return result
		}
	}
	result.mounted = inMountTable(mountPath)
	return result
}

func deviceOf(info os.FileInfo) *string {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	return pointer(fmt.Sprint(stat.Dev))
}

func inMountTable(mountPath string) bool {
	// Not Linux, or /proc is not mounted: st_dev is the only signal available.
	table, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return false
	}
	for line := range strings.SplitSeq(string(table), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 1 && fields[1] == mountPath {
			return true
		}
	}
	return false
}

func pointer[T any](value T) *T { return &value }
