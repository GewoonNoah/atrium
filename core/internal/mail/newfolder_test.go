package mail

import (
	"strings"
	"testing"
)

func TestNewFolder(t *testing.T) {
	p := startProvider(t)
	s := open(t, t.TempDir())
	m := p.add(t, s)

	top, err := s.NewFolder(t.Context(), m.ID, "", "  Clients ")
	if err != nil || top.Name != "Clients" {
		t.Fatalf("at the top: %+v, %v", top, err)
	}
	inside, err := s.NewFolder(t.Context(), m.ID, top.ID, "Halden")
	if err != nil || inside.Name != "Clients / Halden" {
		t.Fatalf("inside: %+v, %v", inside, err)
	}
	list, err := s.Folders(t.Context(), m.ID)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, f := range list {
		names = append(names, f.Name)
	}
	if all := strings.Join(names, ","); !strings.Contains(all, "Clients,Clients / Halden") {
		t.Errorf("folders: %s", all)
	}
	for _, name := range []string{"", " ", "a/b", "all*", "Clients", "a\nb", strings.Repeat("x", 101)} {
		if f, err := s.NewFolder(t.Context(), m.ID, "", name); err == nil {
			t.Errorf("%q was made: %+v", name, f)
		}
	}
	if _, err = s.NewFolder(t.Context(), m.ID, "nowhere", "x"); err == nil {
		t.Error("made in a folder that is not there")
	}
}
