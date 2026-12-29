package mail

import (
	"bytes"
	"encoding/base64"
	"image"
	rgb "image/color"
	"image/jpeg"
	"image/png"
	"strings"
	"testing"
)

func portrait(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			img.Set(x, y, rgb.RGBA{200, uint8(y), 0, 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestAPhotoBecomesASmallSquare(t *testing.T) {
	text, ok := strings.CutPrefix(makePhoto(portrait(t, 60, 200)), photoAddress)
	data, err := base64.StdEncoding.DecodeString(text)
	if !ok || err != nil {
		t.Fatal("no photo", err)
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width != photoSize || size.Height != photoSize {
		t.Error(size, err)
	}
	for name, bad := range map[string][]byte{"text": []byte("<svg onload=x>"), "a dot": portrait(t, 1, 1), "nothing": nil} {
		if makePhoto(bad) != "" {
			t.Error(name, "became a photo")
		}
	}
}

func TestPhotosOfSenders(t *testing.T) {
	s := open(t, t.TempDir())
	var boxes []string
	for _, email := range []string{"a@org.example", "b@other.example"} {
		box, err := s.Add(t.Context(), New{Provider: ProviderOutlook, Email: email, Name: email})
		if err != nil {
			t.Fatal(err)
		}
		boxes = append(boxes, box.ID)
	}
	_, _, ch, stop := s.hub.Subscribe(0)
	defer stop()
	news := func() (n int) {
		for len(ch) > 0 {
			if e := <-ch; e.Type == "mail.photo" {
				n++
			}
		}
		return n
	}
	put := func(box string, photos ...PagePhoto) {
		t.Helper()
		if err := s.PutPhotos(t.Context(), box, photos); err != nil {
			t.Fatal(err)
		}
	}
	has := func() bool {
		t.Helper()
		got, err := s.SenderPhotos(t.Context(), []string{"Noor@org.example", "nobody@org.example"})
		if err != nil {
			t.Fatal(err)
		}
		return len(got) == 1 && got[0].Email == "noor@org.example" && strings.HasPrefix(got[0].Photo, photoAddress)
	}
	noor := PagePhoto{"Noor@Org.example", portrait(t, 120, 120)}
	put(boxes[0], noor, PagePhoto{"no address", noor.Data}, PagePhoto{"x@org.example", []byte("no picture")})
	if !has() || news() != 1 {
		t.Error("the photo is not here")
	}
	if put(boxes[0], noor); news() != 0 {
		t.Error("the same photo is no news")
	}
	// Another organisation does not know this person, which says nothing.
	if put(boxes[1], PagePhoto{Email: noor.Email}); !has() || news() != 0 {
		t.Error("another mailbox took it away")
	}
	if put(boxes[0], PagePhoto{Email: noor.Email}); has() || news() != 1 {
		t.Error("a photo that is gone stays")
	}
	put(boxes[0], noor)
	if err := s.Remove(t.Context(), boxes[0]); err != nil || has() {
		t.Error("it stays after the mailbox", err)
	}
	if err := s.PutPhotos(t.Context(), boxes[0], []PagePhoto{noor}); err == nil {
		t.Error("photos for a mailbox that is gone")
	}
}
