package mail

import (
	"bytes"
	"image"
	"image/png"
	"strings"
	"testing"
)

func logo(t *testing.T) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, 600, 100))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestTheSignatureComesOnce(t *testing.T) {
	s := Signature{Text: "Kind regards,\nAlex", Picture: &Picture{Name: "Logo"}}
	full := "Kind regards,\nAlex\n\n[image: Logo]"
	for text, want := range map[string]string{
		"":                             full,
		"Hi":                           "Hi\n\n" + full,
		"Hi\n\nKind regards,\n":        "Hi\n\n" + full,
		"Hi\n\nKind regards,\nAlex":    "Hi\n\n" + full,
		"Hi\n\n" + full:                "Hi\n\n" + full,
		"He wrote: Kind regards,":      "He wrote: Kind regards,\n\n" + full,
		"Hi\n\n" + full + "\n\n> more": "Hi\n\n" + full + "\n\n> more",
	} {
		if got := s.Under(text); got != want {
			t.Errorf("%q: %q", text, got)
		}
	}
	if got := (Signature{}).Under("Hi\n"); got != "Hi" {
		t.Errorf("%q", got)
	}
}

func TestASignatureWithALogo(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	m := p.add(t, s)
	data := logo(t)
	if err := s.SetSignaturePicture(t.Context(), m.ID, &Picture{Name: "x", Data: []byte("<svg/>")}); err == nil {
		t.Error("that is no picture")
	}
	if err := s.SetSignaturePicture(t.Context(), m.ID, &Picture{Name: "Our [logo]", Data: data}); err != nil {
		t.Fatal(err)
	}
	if err := s.SetSignature(t.Context(), m.ID, "Alex"); err != nil {
		t.Fatal(err)
	}
	text, err := s.Finish(t.Context(), Outgoing{MailboxID: m.ID, Text: "Hi"}, false)
	if err != nil || text != "Hi\n\nAlex\n\n[image: Our logo]" {
		t.Fatalf("%q %v", text, err)
	}
	c, err := s.compose(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{Email: "x@example.com"}}, Text: text}, false)
	if err != nil {
		t.Fatal(err)
	}
	raw := string(c.raw)
	for _, want := range []string{"multipart/alternative", "multipart/related", "Content-Id: <logo", "cid:logo", "Content-Disposition: inline; filename="} {
		if !strings.Contains(raw, want) {
			t.Errorf("%s is missing in\n%.2000s", want, raw)
		}
	}
	got := parse(c.raw)
	if strings.TrimSpace(got.text) != text {
		t.Errorf("the text: %q", got.text)
	}
	if len(got.files) != 1 || !got.files[0].Inline {
		t.Errorf("the files: %+v", got.files)
	}
	// Who takes the line out sends no picture.
	if c, err = s.compose(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{Email: "x@example.com"}}, Text: "Hi"}, false); err != nil || bytes.Contains(c.raw, []byte("image/png")) {
		t.Errorf("%v\n%.1000s", err, c.raw)
	}
	if err = s.SetSignaturePicture(t.Context(), m.ID, nil); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Signature(t.Context(), m.ID); got.Full() != "Alex" {
		t.Errorf("%+v", got)
	}
}
