package api_test

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
)

func uploadFile(t *testing.T, base, chatID string, size int) (int, map[string]any) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, _ := mw.CreateFormFile("file", "big.bin")
	_, _ = part.Write(bytes.Repeat([]byte("x"), size))
	_ = mw.Close()
	req, _ := http.NewRequest("POST", base+"/v1/chats/"+chatID+"/messages", &body)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func errorOf(out map[string]any) (code, msg string) {
	e, _ := out["error"].(map[string]any)
	code, _ = e["code"].(string)
	msg, _ = e["message"].(string)
	return
}

// An attachment over the cap is refused with a clear answer, one under it is sent.
func TestUploadOverTheCapIsRefusedWithAClearAnswer(t *testing.T) {
	t.Parallel()
	ts := serveWith(t, func(md *media.Store) { md.SetLimits(2<<20, 1) })
	chat := chatNamed(t, ts, "Emma Clarke")
	if code, out := uploadFile(t, ts.URL, chat.ID, 1<<10); code != 200 {
		t.Fatalf("a small file: %d %v", code, out)
	}
	code, out := uploadFile(t, ts.URL, chat.ID, 3<<20)
	c, msg := errorOf(out)
	if code != 413 || c != "too_large" || !strings.Contains(msg, "limit") && !strings.Contains(msg, "larger") {
		t.Errorf("a file over the cap: %d %s %q", code, c, msg)
	}
}

// With too little free disk space nothing is accepted, and the answer says what to do.
func TestUploadIsRefusedWhenTheDiskIsAlmostFull(t *testing.T) {
	t.Parallel()
	ts := serveWith(t, func(md *media.Store) { md.SetLimits(0, 1<<62) }) // more free space than any disk has
	chat := chatNamed(t, ts, "Emma Clarke")
	code, out := uploadFile(t, ts.URL, chat.ID, 1<<10)
	c, msg := errorOf(out)
	if code != 507 || c != "low_disk" || !strings.Contains(msg, "Free some space") {
		t.Errorf("low disk: %d %s %q", code, c, msg)
	}
}

// The file of a deleted message can still be opened, but must not end up in the cache of the app.
func TestFileOfADeletedMessage(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	code, out := uploadFile(t, ts.URL, chatNamed(t, ts, "Emma Clarke").ID, 100_000)
	if code != 200 {
		t.Fatal(code, out)
	}
	id := out["id"].(string)
	call(t, ts, "DELETE", "/v1/messages/"+id, nil, nil)
	var was model.Message
	call(t, ts, "GET", "/v1/messages/"+id+"/deleted", nil, &was)
	if len(was.Attachments) != 1 {
		t.Fatalf("unexpected message: %+v", was)
	}
	for range 400 {
		req, _ := http.NewRequest("GET", ts.URL+was.Attachments[0].URL, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Range", "bytes=70000-")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if res.StatusCode != http.StatusPartialContent || !bytes.Equal(raw, bytes.Repeat([]byte("x"), 30_000)) {
			t.Fatalf("unexpected answer: %d, %d bytes", res.StatusCode, len(raw))
		}
		if res.Header.Get("Cache-Control") == "no-store" {
			return // it is encrypted now
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Error("the file was never encrypted")
}
