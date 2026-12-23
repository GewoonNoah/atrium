package kept

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/vault"
)

func TestFilesOfDeletedMessages(t *testing.T) {
	ctx, dir := t.Context(), t.TempDir()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	Start(ctx, zerolog.Nop(), st, md, vault.InMemory())
	eventually := func(what string, ok func() bool) {
		t.Helper()
		for range 400 {
			if ok() {
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
		t.Fatal("timed out: " + what)
	}

	if _, err = st.UpsertAccount(ctx, "a", store.AccountPatch{Network: "signal", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	chat, err := st.ResolveChat(ctx, "!signal.1:x", store.ChatMeta{AccountID: "a", Network: "signal", Kind: "group"})
	if err != nil {
		t.Fatal(err)
	}
	put := func(text string, messages ...string) string {
		t.Helper()
		id, size, err := md.Put(strings.NewReader(text))
		if err == nil {
			err = st.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: "image/png", Size: size})
		}
		for _, m := range messages {
			if err == nil {
				_, err = st.InsertMessage(ctx, store.NewMessage{ID: m, ChatID: chat.ID, Kind: "media", Attachments: []model.Attachment{{ID: id, Kind: "image"}}})
			}
		}
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	alone, shared := put("only here", "1"), put("in two messages", "2", "3")
	for _, id := range []string{"1", "2"} {
		if _, err = st.MarkMessageDeleted(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
	eventually("the file is encrypted", func() bool { return md.Sealed(alone) && !md.Plain(alone) })
	path, _ := md.Path(alone)
	if raw, _ := os.ReadFile(path + ".sealed"); len(raw) == 0 || bytes.Contains(raw, []byte("only here")) {
		t.Error("the file is not encrypted")
	}
	f, size, sealed, err := md.Reader(alone)
	if err != nil || !sealed || size != 9 {
		t.Fatal(size, sealed, err)
	}
	if raw, _ := io.ReadAll(f); string(raw) != "only here" {
		t.Errorf("read %q", raw)
	}
	_ = f.Close()
	if !md.Plain(shared) || md.Sealed(shared) {
		t.Error("a file that another message still shows was encrypted")
	}

	if err = st.ForgetDeleted(ctx, "1"); err != nil {
		t.Fatal(err)
	}
	eventually("the file is gone", func() bool { return !md.Has(alone) })
}
