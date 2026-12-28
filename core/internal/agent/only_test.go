package agent

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestTheChoiceOfMailboxesStays(t *testing.T) {
	dir := t.TempDir()
	read := func() *Access { return NewAccess(dir, filepath.Join(dir, "core")) }
	if a := read(); a.MailOnly() != nil || a.CalendarOnly() != nil {
		t.Error("without a choice it is not everything")
	}
	a := read()
	if err := a.SetMailOnly([]string{"a", "b"}); err != nil {
		t.Fatal(err)
	}
	if got := read(); !slices.Equal(got.MailOnly(), []string{"a", "b"}) || got.CalendarOnly() != nil {
		t.Errorf("%v %v", got.MailOnly(), got.CalendarOnly())
	}
	if err := a.SetMailOnly([]string{}); err != nil {
		t.Fatal(err)
	}
	if got := read().MailOnly(); got == nil || len(got) != 0 {
		t.Errorf("nothing became %v", got)
	}
	if err := a.SetMailOnly(nil); err != nil {
		t.Fatal(err)
	}
	if got := read().MailOnly(); got != nil || a.MailOnly() != nil {
		t.Errorf("everything became %v", got)
	}
	for _, broken := range []string{"", "null", "{", `"a"`} {
		if err := os.WriteFile(filepath.Join(dir, calendarOnlyFile), []byte(broken), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := read().CalendarOnly(); got == nil || len(got) != 0 {
			t.Errorf("a broken file %q gives %v", broken, got)
		}
	}
}

func TestLessCountsAlsoWhenItCannotBeWritten(t *testing.T) {
	dir := t.TempDir()
	a := NewAccess(dir, filepath.Join(dir, "core"))
	// A folder with something in it, in the place of the file.
	if err := os.MkdirAll(filepath.Join(dir, mailOnlyFile, "x"), 0o700); err != nil {
		t.Fatal(err)
	}
	if a.mailOnly = nil; a.SetMailOnly([]string{"a"}) == nil {
		t.Fatal("it was written")
	}
	if !slices.Equal(a.MailOnly(), []string{"a"}) {
		t.Errorf("%v", a.MailOnly())
	}
	if a.SetMailOnly([]string{"b"}) == nil || len(a.MailOnly()) != 0 {
		t.Errorf("more counts before it is written: %v", a.MailOnly())
	}
	if a.SetMailOnly(nil) == nil || a.MailOnly() == nil {
		t.Error("everything counts before it is written")
	}
}
