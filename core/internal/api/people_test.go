package api_test

import (
	"bytes"
	"image"
	"image/png"
	"net/http"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func putPhoto(t *testing.T, base, chatID string, body []byte) int {
	t.Helper()
	req, _ := http.NewRequest("PUT", base+"/v1/chats/"+chatID+"/avatar", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

func TestGroupPhoto(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	group := chatNamed(t, ts, "Book club")
	if !group.Capabilities.SetAvatar {
		t.Fatal("a group must offer a photo")
	}
	var png1 bytes.Buffer
	_ = png.Encode(&png1, image.NewRGBA(image.Rect(0, 0, 8, 8)))
	if code := putPhoto(t, ts.URL, group.ID, png1.Bytes()); code != 200 {
		t.Fatalf("set photo: %d", code)
	}
	var got model.Chat
	call(t, ts, "GET", "/v1/chats/"+group.ID, nil, &got)
	if !strings.HasPrefix(got.AvatarURL, "/v1/media/") {
		t.Fatalf("avatar = %q", got.AvatarURL)
	}
	if code := putPhoto(t, ts.URL, group.ID, []byte("<html>not an image</html>")); code != 400 {
		t.Errorf("a non-image must be refused, got %d", code)
	}
	if code := putPhoto(t, ts.URL, group.ID, nil); code != 400 {
		t.Errorf("an empty body must be refused, got %d", code)
	}
	if code := call(t, ts, "DELETE", "/v1/chats/"+group.ID+"/avatar", nil, nil); code != 200 {
		t.Fatalf("remove photo: %d", code)
	}
	var after model.Chat
	call(t, ts, "GET", "/v1/chats/"+group.ID, nil, &after)
	if after.AvatarURL != "" {
		t.Errorf("avatar after removal = %q", after.AvatarURL)
	}
	dm := chatNamed(t, ts, "Sanne Verhoef")
	if dm.Capabilities.SetAvatar || putPhoto(t, ts.URL, dm.ID, png1.Bytes()) != 400 {
		t.Error("a one-to-one chat has no group photo")
	}
}

func TestAccountOwnName(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	var list []model.Account
	call(t, ts, "GET", "/v1/accounts", nil, &list)
	var work *model.Account
	for i, a := range list {
		if a.ID == "a-demo-whatsapp-work" {
			work = &list[i]
		}
	}
	if work == nil || work.CustomName != "Work" {
		t.Fatalf("work account = %+v", work)
	}
	var got model.Account
	if code := call(t, ts, "PATCH", "/v1/accounts/"+work.ID, map[string]any{"custom_name": "  Studio "}, &got); code != 200 || got.CustomName != "Studio" {
		t.Fatalf("rename: %d %+v", code, got)
	}
	if code := call(t, ts, "PATCH", "/v1/accounts/"+work.ID, map[string]any{"custom_name": strings.Repeat("x", 41)}, nil); code != 400 {
		t.Errorf("a long name must be refused, got %d", code)
	}
	var cleared model.Account
	if code := call(t, ts, "PATCH", "/v1/accounts/"+work.ID, map[string]any{"custom_name": ""}, &cleared); code != 200 || cleared.CustomName != "" {
		t.Errorf("clearing the name: %d %+v", code, cleared)
	}
	if code := call(t, ts, "PATCH", "/v1/accounts/nope", map[string]any{"custom_name": "x"}, nil); code != 404 {
		t.Errorf("unknown account: %d", code)
	}
}

func TestReadOnlyChat(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	ro := chatNamed(t, ts, "Atrium news")
	if !ro.ReadOnly || ro.Capabilities.React {
		t.Fatalf("channel = readonly %v react %v", ro.ReadOnly, ro.Capabilities.React)
	}
	if code := call(t, ts, "POST", "/v1/chats/"+ro.ID+"/messages", map[string]any{"text": "hi"}, nil); code != 400 {
		t.Errorf("writing in a read-only chat: %d", code)
	}
	club := chatNamed(t, ts, "Club announcements")
	if !club.ReadOnly || !club.Capabilities.React {
		t.Errorf("announcement group = readonly %v react %v", club.ReadOnly, club.Capabilities.React)
	}
	open := chatNamed(t, ts, "design-review")
	if open.ReadOnly {
		t.Error("an ordinary group is not read-only")
	}
}

func TestDemoSampleMessages(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	chat := chatNamed(t, ts, "Tom Bakker")
	var fwd, contact, rich, failed bool
	for _, m := range messages(t, ts, chat.ID) {
		fwd = fwd || (m.Forwarded != nil && m.Forwarded.From == "Lisa de Wit")
		contact = contact || (len(m.Contacts) == 1 && m.Contacts[0].Phones[0].Digits != "")
		rich = rich || strings.Contains(m.HTML, "<pre><code>")
		failed = failed || m.Status == model.StatusFailed
	}
	if !fwd || !contact || !rich || !failed {
		t.Errorf("forwarded %v contact %v rich %v failed %v", fwd, contact, rich, failed)
	}
	var members []model.Person
	call(t, ts, "GET", "/v1/chats/"+chatNamed(t, ts, "Street party committee").ID+"/members", nil, &members)
	if len(members) != 201 {
		t.Errorf("members = %d, want 200 and you", len(members))
	}
}
