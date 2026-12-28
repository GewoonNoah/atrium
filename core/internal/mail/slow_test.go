package mail

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/zalando/go-keyring"

	"github.com/IAMichan/atrium/core/internal/keychain"
)

// 25 MB of files is about 34 MB of mail. At 512 kbit/s that takes nine minutes: with a fixed limit
// of five it was cut off every time, and nobody could tell whether it had arrived.
func TestALargeMailHasTimeOnASlowLine(t *testing.T) {
	if got := sendLimit(34 << 20); got < 15*time.Minute || got > time.Hour {
		t.Errorf("a mail of 34 MB gets %v", got)
	}
	if got := sendLimit(2000); got != 5*time.Minute {
		t.Errorf("a small mail gets %v", got)
	}
}

func TestPasswordsThatCannotBeReadAreNotThrownAway(t *testing.T) {
	keyring.MockInitWithError(errors.New("no keychain"))
	t.Cleanup(keyring.MockInit)
	s := &keychain.Store{Service: keyringService, File: filepath.Join(t.TempDir(), "mail-passwords.json")}
	if _, err := s.Set("one", "a"); err != nil {
		t.Fatal(err)
	}
	// A folder in its place is something that is there and cannot be read, on every system.
	if err := os.Rename(s.File, s.File+".kept"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(s.File, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Set("two", "b"); err == nil {
		t.Error("a password was written over a list that could not be read")
	}
	if _, err := s.Get("one", keychain.InFile); err == nil || isMissingSecret(err) {
		t.Errorf("a list that cannot be read counts as a password that is not there: %v", err)
	}
	if err := os.Remove(s.File); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(s.File+".kept", s.File); err != nil {
		t.Fatal(err)
	}
	if v, err := s.Get("one", keychain.InFile); err != nil || v != "a" {
		t.Errorf("the first password: %q, %v", v, err)
	}
}
