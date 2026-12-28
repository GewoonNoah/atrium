package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/confine"
)

// The process of an account may only do what internal/confine leaves it, also when it is the cloud that
// starts it.
func TestTheProcessOfAnAccountIsConfined(t *testing.T) {
	if !confine.Folders() {
		t.Skip("this kernel has no Landlock")
	}
	r, _ := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(context.Background()); err != nil {
		t.Fatal(err)
	}
	until(t, "a process that is confined", func() bool {
		all, _ := filepath.Glob("/proc/[0-9]*/status")
		for _, p := range all {
			status, _ := os.ReadFile(p)
			if strings.Contains(string(status), fmt.Sprintf("\nPPid:\t%d\n", os.Getpid())) && strings.Contains(string(status), "\nNoNewPrivs:\t1\n") {
				_, err := os.ReadFile(filepath.Join(filepath.Dir(p), "environ"))
				return err != nil || os.Getuid() == 0 // its memory is its own too, but root reads everything
			}
		}
		return false
	})
}
