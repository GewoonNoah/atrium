package mail

import (
	"bytes"
	"encoding/binary"
	"image/png"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
)

// icoOf is an icon of the older kind: blue, and see-through in the top row.
func icoOf(w, h int) []byte {
	var dib bytes.Buffer
	for _, v := range []any{uint32(40), int32(w), int32(2 * h), uint16(1), uint16(32), [6]uint32{}} {
		_ = binary.Write(&dib, binary.LittleEndian, v)
	}
	for y := range h {
		for range w {
			a := byte(255)
			if y == h-1 {
				a = 0
			}
			dib.Write([]byte{200, 100, 0, a})
		}
	}
	var out bytes.Buffer
	for _, v := range []any{[3]uint16{0, 1, 1}, [4]byte{byte(w), byte(h)}, uint16(1), uint16(32), uint32(dib.Len()), uint32(22)} {
		_ = binary.Write(&out, binary.LittleEndian, v)
	}
	return append(out.Bytes(), dib.Bytes()...)
}

func TestReadingAnIco(t *testing.T) {
	img, err := png.Decode(bytes.NewReader(icoPicture(icoOf(32, 32))))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, b, a := img.At(3, 31).RGBA(); img.Bounds().Dx() != 32 || r != 0 || b>>8 != 200 || a>>8 != 255 {
		t.Error("the colours are wrong", r, b, a)
	}
	if _, _, _, a := img.At(3, 0).RGBA(); a != 0 {
		t.Error("it is upside down")
	}
	whole := icoOf(32, 32)
	for n := range whole {
		icoPicture(whole[:n]) // does not panic
	}
}

func TestTheSiteOfASender(t *testing.T) {
	for domain, want := range map[string]string{
		"em.shop.nl": "shop.nl", "Shop.NL.": "shop.nl", "eu.temuemail.com": "temu.com", "gmail.com": "",
		"temu-email.com": "temu-email.com", "192.168.1.1": "", "printer.local": "", "localhost": "", "shop.nl/x": "", "shop.nl:8080": "", "": "",
	} {
		if got := senderSite(domain); got != want {
			t.Errorf("%q: %q", domain, got)
		}
	}
}

func TestTheLogosOfSenders(t *testing.T) {
	hub := events.NewHub()
	s, err := Open(t.Context(), Options{Log: zerolog.Nop(), Hub: hub, Dir: t.TempDir(), Logos: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	pages := map[string]string{"shop.nl/": "<p>Hi", "shop.nl/apple-touch-icon.png": "icon", "none.nl/": "<p>Hi"}
	s.finder = sites(t, pages)
	if err = s.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	_, _, ch, cancel := hub.Subscribe(0)
	defer cancel()
	ask := func() *SenderLogos {
		t.Helper()
		got, err := s.SenderLogos(t.Context(), []string{"em.shop.nl", "shop.nl", "none.nl", "gmail.com"})
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := ask(); len(got.Logos) != 0 || len(got.Sites) != 3 || got.Sites["em.shop.nl"] != "shop.nl" {
		t.Errorf("%+v", got)
	}
	select {
	case e := <-ch:
		if l, ok := e.Data.(SenderLogo); e.Type != "mail.logo" || !ok || l.Site != "shop.nl" || l.Logo == "" {
			t.Errorf("%+v", e)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("no logo came")
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		var n int
		if err = s.db.r.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM sender_logos WHERE again > ?`, time.Now().UnixMilli()).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n == 2 {
			break
		}
		if time.Now().After(end) {
			t.Fatal("what has no logo is not remembered")
		}
	}
	if got := ask(); len(got.Logos) != 1 || got.Logos[0].Site != "shop.nl" {
		t.Errorf("%+v", got)
	}

	// A site that is gone later keeps the logo that was there.
	s.finder = sites(t, nil)
	if err = s.fetchLogo(t.Context(), "shop.nl"); err != nil || len(ask().Logos) != 1 {
		t.Error("the logo is gone", err)
	}
}
