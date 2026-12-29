package sync_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/jpeg"
	"math/rand"
	"slices"
	"testing"

	async "github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/syncserver"
)

const (
	photoA = "photo-aaaaaa1"
	photoB = "photo-bbbbbb1"
)

// photo makes a picture that does not compress well, of about 95 KB with side 400 and 155 KB with side 510.
func photo(t *testing.T, side int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, side, side))
	r := rand.New(rand.NewSource(int64(side)))
	_, _ = r.Read(img.Pix)
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 75}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func round(t *testing.T, all ...*device) {
	t.Helper()
	for _, d := range all {
		if err := d.eng.SyncNow(context.Background()); err != nil {
			t.Fatal(d.name, err)
		}
	}
}

func wantBackgrounds(t *testing.T, d *device, want ...string) {
	t.Helper()
	if got, err := d.eng.Backgrounds(); err != nil || !slices.Equal(got, want) {
		t.Fatalf("%s has %v (%v), want %v", d.name, got, err, want)
	}
}

func put(t *testing.T, d *device, id string, data []byte) {
	t.Helper()
	if err := d.eng.PutBackground(id, data); err != nil {
		t.Fatal(err)
	}
}

func TestBackgroundsAreOnEveryDevice(t *testing.T) {
	e := newServer(t, nil)
	a, b := newDevice(t, "a"), newDevice(t, "b")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	img := photo(t, 400)
	put(t, a, photoA, img)
	put(t, b, photoB, photo(t, 40))
	round(t, a, b, a)
	wantBackgrounds(t, a, photoA, photoB)
	wantBackgrounds(t, b, photoA, photoB)
	if got, _ := b.eng.Background(photoA); !bytes.Equal(got, img) {
		t.Error("the picture is not the same")
	}

	if err := b.eng.RemoveBackground(photoA); err != nil {
		t.Fatal(err)
	}
	round(t, b, a)
	wantBackgrounds(t, a, photoB)
	if _, err := a.eng.Background(photoA); !errors.Is(err, sql.ErrNoRows) {
		t.Error("it is still there:", err)
	}
	if left := a.eng.Records("bg")[photoA]; left != nil {
		t.Error("the bytes of a removed picture stay in the account")
	}

	put(t, b, photoA, img) // an undo
	round(t, b, a)
	wantBackgrounds(t, a, photoA, photoB)
}

func TestOnlyPicturesOfAtriumAreBackgrounds(t *testing.T) {
	e := newServer(t, nil)
	a, b := newDevice(t, "a"), newDevice(t, "b")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	good := photo(t, 40)
	for id, data := range map[string][]byte{
		"../../etc/passwd": good, "photo-X": good, photoA: []byte("<svg onload=alert(1)>"), photoB: make([]byte, async.MaxBackground+1),
	} {
		if err := a.eng.PutBackground(id, data); !errors.Is(err, async.ErrBackground) {
			t.Errorf("%s: %v", id, err)
		}
		a.eng.Forge("bg", id, map[string]any{"img": base64.StdEncoding.EncodeToString(data)})
	}
	if err := a.eng.PushForged(context.Background()); err != nil {
		t.Fatal(err)
	}
	round(t, b)
	wantBackgrounds(t, b)
}

// Many large pictures do not fit in one request, also not when the key is replaced.
func TestManyBackgrounds(t *testing.T) {
	e := newServer(t, nil)
	a, b := newDevice(t, "a"), newDevice(t, "b")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	img := photo(t, 510)
	if len(img) < 150<<10 || len(img) > async.MaxBackground {
		t.Fatal("not a good size for this test:", len(img))
	}
	for i := range 48 {
		put(t, a, "photo-many"+string(rune('a'+i/10))+string(rune('0'+i%10)), img)
	}
	if err := a.eng.PutBackground(photoB, img); !errors.Is(err, async.ErrBackgroundsFull) {
		t.Error("there is no end to it:", err)
	}
	round(t, a, b)
	if got, _ := b.eng.Backgrounds(); len(got) != 48 {
		t.Fatalf("%d came over", len(got))
	}
	if _, err := a.eng.RotateKey(context.Background(), pass1); err != nil {
		t.Fatal(err)
	}
}

// Pictures never fill an account: what is left is for everything else.
func TestBackgroundsLeaveRoom(t *testing.T) {
	e := newServer(t, func(c *syncserver.Config) { c.QuotaBytes = 700 << 10 })
	a, b := newDevice(t, "a", "bob"), newDevice(t, "b", "bob")
	signUp(t, e, a)
	signIn(t, e, b, pass1)
	img := photo(t, 510)
	for _, id := range []string{photoA, photoB, "photo-cccccc1", "photo-dddddd1"} {
		put(t, a, id, img)
	}
	if err := a.eng.PutSettings(map[string]json.RawMessage{"pref:theme": json.RawMessage(`"dark"`)}); err != nil {
		t.Fatal(err)
	}
	round(t, a, b)
	got, _ := b.eng.Backgrounds()
	if len(got) == 0 || len(got) == 4 {
		t.Errorf("%d pictures came over", len(got))
	}
	if doc, _ := b.eng.Settings(); string(doc["pref:theme"]) != `"dark"` {
		t.Error("the settings did not come over")
	}
	if _, err := a.eng.RotateKey(context.Background(), pass1); err != nil {
		t.Error("the key cannot be replaced:", err)
	}
}
