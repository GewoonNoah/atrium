package handsfree

import (
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/model"
)

func dms(titles ...string) []*model.Chat {
	var out []*model.Chat
	for _, t := range titles {
		out = append(out, &model.Chat{ID: t, Title: t, Kind: "dm", Network: "whatsapp"})
	}
	return out
}

func TestNear(t *testing.T) {
	chats := dms("Marijn Bakker", "Wietske", "Tjeerd de Boer", "Jorrit", "Sanne Verhoef", "Anouk", "Noah van den Broek", "Mama")
	for heard, want := range map[string]string{
		"Marein": "Marijn Bakker", "Vietske": "Wietske", "Cheerd": "Tjeerd de Boer", "Jorid": "Jorrit", "Zanna": "Sanne Verhoef",
		"Anoek": "Anouk", "Noa": "Noah van den Broek",
	} {
		found := find(chats, heard)
		if len(found) == 0 {
			found = near(chats, heard)
		}
		if len(found) == 0 || found[0].chat.ID != want {
			t.Errorf("%q gives %v, want %q", heard, found, want)
		}
	}
	for _, heard := range []string{"koffie", "de supermarkt", "Maximiliaan"} {
		if found := near(chats, heard); len(found) > 0 {
			t.Errorf("%q sounds like %q", heard, found[0].chat.Title)
		}
	}
	if who, text := split(chats, "Jorid ik kom later"); who != "Jorid" || text != "ik kom later" {
		t.Errorf("split gives %q and %q", who, text)
	}
}

func TestRefused(t *testing.T) {
	s := &Service{now: time.Now, known: dms("Geert", "Tjeerd", "Sanne"), knownAt: time.Now()}
	b := brain{s: s, ss: &session{named: "keert", refused: "Geert"}}
	for said, want := range map[string]string{
		"nee, ik bedoel Keert": "Keert", "nee, naar Sanne": "Sanne", "ik bedoel morgen om acht uur": "", "nee, keert": "keert",
		"nee, maak ervan ik kom naar Sanne": "",
	} {
		if who, _ := b.otherWho(t.Context(), said); who != want {
			t.Errorf("%q gives %q, want %q", said, who, want)
		}
	}
	if found := near(b.without(s.known, "Geert"), "Keert"); len(found) == 0 || found[0].chat.ID != "Tjeerd" {
		t.Errorf("Keert finds %v", found)
	}
}

func TestPersonBeforeGroup(t *testing.T) {
	chats := dms("Jan de Vries")
	chats = append(chats, &model.Chat{ID: "g", Title: "Jan en Piet", Kind: "group", Network: "whatsapp"})
	if found := find(chats, "Jan"); !certain(found) || found[0].chat.ID != "Jan de Vries" {
		t.Errorf("Jan finds %v", found)
	}
}

func TestLikely(t *testing.T) {
	s := &Service{now: time.Now}
	chats := dms("Jan de Vries", "Jan Willem Bos")
	ago := func(d time.Duration) int64 { return time.Now().Add(-d).UnixMilli() }
	chats[1].LastActivityAt = ago(time.Hour)
	chats[0].LastActivityAt = ago(200 * 24 * time.Hour)
	if m, ok := s.likely(find(chats, "Jan")); !ok || m.chat.ID != "Jan Willem Bos" {
		t.Error("the one of today is not chosen")
	}
	chats[0].LastActivityAt = ago(30 * 24 * time.Hour)
	if _, ok := s.likely(find(chats, "Jan")); ok {
		t.Error("it does not ask which Jan")
	}
}

func TestLearn(t *testing.T) {
	o := Options{Log: zerolog.Nop(), Dir: filepath.Join(t.TempDir(), "handsfree")}
	s, err := New(o)
	if err != nil {
		t.Fatal(err)
	}
	chats := dms("Marijn", "Hanne", "Sanne")
	s.learn(chats, "Marlijn", chats[0])
	s.learn(chats, "Hanne", chats[2])     // that is somebody
	s.learn(chats, "Piet Hein", chats[0]) // that is no mistake of the ear
	if s, err = New(o); err != nil {
		t.Fatal(err)
	}
	b := brain{s: s, ss: &session{}}
	if found := b.find(chats, "Marlijn"); len(found) != 1 || found[0].chat.ID != "Marijn" || found[0].score != 1 {
		t.Errorf("Marlijn finds %v", found)
	}
	if found := b.find(chats, "Hanne"); found[0].chat.ID != "Hanne" {
		t.Errorf("Hanne finds %v", found)
	}
	if len(s.learned) != 1 {
		t.Errorf("learned %v", s.learned)
	}
}

func TestSpelled(t *testing.T) {
	var got []string
	for _, title := range []string{"Mama ❤️", "+31 6 12345678", "Noah | Infaris", "Anne-Fleur"} {
		got = append(got, spelled(title))
	}
	if want := []string{"Mama", "", "Noah Infaris", "Anne-Fleur"}; !slices.Equal(got, want) {
		t.Errorf("got %q", got)
	}
}

func BenchmarkFind(b *testing.B) {
	var titles []string
	for i := range 5000 {
		titles = append(titles, []string{"Marijn", "Sanne", "Koen", "Tjeerd", "Familie"}[i%5]+" "+[]string{"Bakker", "Verhoef", "de Vries"}[i%3])
	}
	chats := dms(titles...)
	b.Run("find", func(b *testing.B) {
		for b.Loop() {
			find(chats, "Marein Bakker")
		}
	})
	b.Run("near", func(b *testing.B) {
		for b.Loop() {
			near(chats, "Zanna")
		}
	})
}
