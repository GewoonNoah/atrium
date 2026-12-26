package syncserver

import (
	"testing"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

func TestMovedAddress(t *testing.T) {
	read := func(v string) (*proto.Moved, error) {
		c, err := ConfigFromEnv(func(k string) string {
			if k == "ATRIUM_SYNC_MOVED" {
				return v
			}
			return ""
		})
		return c.Moved, err
	}
	if m, err := read(""); m != nil || err != nil {
		t.Errorf("without it: %v %v", m, err)
	}
	m, err := read("https://old.example.org https://new.example.org")
	if err != nil || *m != (proto.Moved{From: "https://old.example.org", To: "https://new.example.org"}) {
		t.Errorf("got %v %v", m, err)
	}
	// The page compares these with its own address, so they have to be exactly that.
	for _, v := range []string{
		"https://new.example.org", "https://a.org https://a.org", "https://a.org https://b.org/", "https://a.org https://B.org",
		"https://a.org javascript:alert(1)", "https://a.org https://u@b.org", "a.org b.org", "https://a.org https://b.org https://c.org",
	} {
		if _, err := read(v); err == nil {
			t.Errorf("%q was taken", v)
		}
	}
}
