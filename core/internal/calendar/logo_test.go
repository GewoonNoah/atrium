package calendar

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"image/png"
	"strings"
	"testing"
)

func picture(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 64, 64))
	for i := range 64 {
		img.Set(i, i, color.RGBA{0xe5, 0x38, 0x2b, 0xff})
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestLogoOfAnAccount(t *testing.T) {
	t.Parallel()
	s := open(t, Options{Demo: true})
	start(t, s)
	overview := func() *Overview {
		t.Helper()
		o, err := s.Overview(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		return o
	}
	o := overview()
	if o.Logos == nil || len(o.Logos) != 0 {
		t.Fatalf("the app cannot tell that logos work here: %+v", o.Logos)
	}
	work, home := o.Calendars[0], o.Calendars[1]
	set := func(id string, data []byte) error {
		_, err := s.PatchCalendar(t.Context(), id, CalendarPatch{Logo: &data})
		return err
	}
	if err := set(work.ID, picture(t)); err != nil {
		t.Fatal(err)
	}
	o = overview()
	if len(o.Logos) != 1 || o.Logos[0].AccountID != work.AccountID || o.Logos[0].Group != work.Group || !strings.HasPrefix(o.Logos[0].Logo, "data:image/png;base64,") {
		t.Fatalf("%+v", o.Logos)
	}

	// An agent that may not see the calendars of an account does not see its logo.
	for id, want := range map[string]int{work.ID: 1, home.ID: 0} {
		if some, err := s.Overview(Within(t.Context(), []string{id})); err != nil || len(some.Logos) != want {
			t.Errorf("%s: %+v, %v", id, some.Logos, err)
		}
	}

	var no *Invalid
	if err := set(work.ID, []byte("no picture")); !errors.As(err, &no) {
		t.Errorf("%v", err)
	}
	if err := set("none", picture(t)); !errors.Is(err, ErrNotFound) {
		t.Errorf("%v", err)
	}
	if len(overview().Logos) != 1 {
		t.Error("a picture that is none took the logo away")
	}
	if err := set(work.ID, []byte{}); err != nil || len(overview().Logos) != 0 {
		t.Errorf("it is still there: %v", err)
	}
}

func TestLogoOfInfarisItself(t *testing.T) {
	t.Parallel()
	for group, want := range map[string]string{"": "", "Infaris": "", "Google · me@example.com": "Google · me@example.com"} {
		if got := logoGroup(group); got != want {
			t.Errorf("%q: %q", group, got)
		}
	}
}
