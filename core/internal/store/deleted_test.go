package store

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestDeletedMessageIsKept(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	photo := []model.Attachment{{ID: "pic", Kind: "image"}}
	if err := s.PutMediaMeta(ctx, MediaMeta{ID: "pic", Mime: "image/png"}); err != nil {
		t.Fatal(err)
	}
	unused := func() bool {
		return slices.ContainsFunc(must[[]MediaMeta](t)(s.UnusedMedia(ctx)), func(m MediaMeta) bool { return m.ID == "pic" })
	}
	add(t, s, NewMessage{ID: "1", ChatID: bob.ID, SenderID: "bob", Text: "first", Kind: "media", Attachments: photo})
	must[*model.Message](t)(s.EditMessage(ctx, "1", "second", "", 5))
	if _, err := s.DeletedMessage(ctx, "1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a message that is still there has no deleted content: %v", err)
	}
	if err := s.ForgetDeleted(ctx, "1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("a message that is still there cannot be forgotten: %v", err)
	}

	// The network repeats a deletion; the second time must not wipe what was kept.
	for range 2 {
		if m := must[*model.Message](t)(s.MarkMessageDeleted(ctx, "1")); !m.Deleted || !m.Kept || m.Text != "" || len(m.Attachments) != 0 {
			t.Fatalf("unexpected tombstone: %+v", m)
		}
	}
	was := must[*model.Message](t)(s.DeletedMessage(ctx, "1"))
	if was.Text != "second" || len(was.Attachments) != 1 || was.Attachments[0].URL == "" || was.DeletedAt == 0 {
		t.Errorf("unexpected content: %+v", was)
	}
	if edits := must[[]model.Edit](t)(s.Edits(ctx, "1")); len(edits) != 1 || edits[0].Text != "first" {
		t.Errorf("unexpected edits: %+v", edits)
	}
	if hits := must[[]*model.Message](t)(s.SearchMessages(ctx, ParseSearch("second"))); len(hits) != 0 {
		t.Error("search finds a deleted message")
	}
	if unused() {
		t.Error("the photo of a kept message counts as unused")
	}

	if err := s.ForgetDeleted(ctx, "1"); err != nil {
		t.Fatal(err)
	}
	if m := must[*model.Message](t)(s.GetMessage(ctx, "1")); !m.Deleted || m.Kept {
		t.Errorf("unexpected tombstone: %+v", m)
	}
	if _, err := s.DeletedMessage(ctx, "1"); !errors.Is(err, ErrNotFound) {
		t.Errorf("the content is still here: %v", err)
	}
	if len(must[[]model.Edit](t)(s.Edits(ctx, "1"))) != 0 || !unused() {
		t.Error("the earlier versions or the photo are still here")
	}
}

// What the timer or a single look ends is only kept when the person chose that.
func TestVanishingMessages(t *testing.T) {
	for _, on := range []bool{false, true} {
		s, ctx := open(t), context.Background()
		bob := dm(t, s, "signal", "bob", "Bob")
		if err := s.SetKeepsVanishing(ctx, on); err != nil || must[bool](t)(s.KeepsVanishing(ctx)) != on {
			t.Fatal("the setting did not stay", err)
		}
		for _, id := range []string{"timer", "deleted first"} {
			add(t, s, NewMessage{ID: id, ChatID: bob.ID, Text: "secret"})
			must[*model.Message](t)(s.EditMessage(ctx, id, "changed", "", 5))
			if id != "timer" {
				must[*model.Message](t)(s.MarkMessageDeleted(ctx, id))
			}
			if m := must[*model.Message](t)(s.ExpireMessage(ctx, id)); !m.Deleted || m.Kept != on {
				t.Errorf("%s, %v: unexpected tombstone: %+v", id, on, m)
			}
			if edits := must[[]model.Edit](t)(s.Edits(ctx, id)); (len(edits) == 1) != on {
				t.Errorf("%s, %v: unexpected earlier versions: %+v", id, on, edits)
			}
		}
	}
}

func TestViewOnceIsKeptNextToItsCard(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "signal", "bob", "Bob")
	add(t, s, NewMessage{ID: "once", ChatID: bob.ID, Kind: model.KindViewOnce, Text: model.ViewOnceText})
	if must[*model.Message](t)(s.GetMessage(ctx, "once")).Kept {
		t.Error("a card without content counts as kept")
	}
	if err := s.KeepViewOnce(ctx, "once", "look", "", []model.Attachment{{ID: "pic", Kind: "image"}}); err != nil {
		t.Fatal(err)
	}
	if m := must[*model.Message](t)(s.GetMessage(ctx, "once")); !m.Kept || m.Deleted || m.Text != model.ViewOnceText || len(m.Attachments) != 0 {
		t.Errorf("unexpected card: %+v", m)
	}
	if ids := must[[]string](t)(s.KeptMedia(ctx, func(string) bool { return true })); !slices.Equal(ids, []string{"pic"}) {
		t.Errorf("unexpected files: %v", ids)
	}
	must[*model.Message](t)(s.MarkMessageDeleted(ctx, "once"))
	if was := must[*model.Message](t)(s.DeletedMessage(ctx, "once")); was.Text != "look" || len(was.Attachments) != 1 {
		t.Errorf("unexpected content: %+v", was)
	}

	add(t, s, NewMessage{ID: "two", ChatID: bob.ID, Kind: model.KindViewOnce, Text: model.ViewOnceText})
	if err := s.KeepViewOnce(ctx, "two", "look", "", nil); err != nil {
		t.Fatal(err)
	}
	if err := s.ForgetDeleted(ctx, "two"); err != nil {
		t.Fatal(err)
	}
	if m := must[*model.Message](t)(s.GetMessage(ctx, "two")); m.Kept || m.Deleted {
		t.Errorf("forgetting changed more than the content: %+v", m)
	}
}

// Without a key a message goes, instead of staying in clear.
func TestNothingIsKeptWithoutAKey(t *testing.T) {
	s, ctx := open(t), context.Background()
	s.SetKeep(Keep{})
	bob := dm(t, s, "signal", "bob", "Bob")
	add(t, s, NewMessage{ID: "1", ChatID: bob.ID, Text: "secret"})
	if m := must[*model.Message](t)(s.MarkMessageDeleted(ctx, "1")); !m.Deleted || m.Kept {
		t.Errorf("unexpected tombstone: %+v", m)
	}
}

// Nothing of a deleted message is left in clear in the files of the database.
func TestDeletedMessageIsEncryptedOnDisk(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	for i := range 50 {
		add(t, s, NewMessage{ID: strconv.Itoa(i), ChatID: bob.ID, Text: "something else to say"})
	}
	onDisk := func(word string) bool {
		t.Helper()
		if err := s.Scrub(ctx); err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{s.path, s.path + "-wal"} {
			if raw, _ := os.ReadFile(name); bytes.Contains(raw, []byte(word)) {
				return true
			}
		}
		return false
	}
	add(t, s, NewMessage{ID: "1x", ChatID: bob.ID, Text: "persimmon"})
	must[*model.Message](t)(s.EditMessage(ctx, "1x", "clementine", "", 5))
	if !onDisk("persimmon") || !onDisk("clementine") {
		t.Fatal("this test does not see what is on disk")
	}
	must[*model.Message](t)(s.MarkMessageDeleted(ctx, "1x"))
	if onDisk("persimmon") || onDisk("clementine") {
		t.Error("the text is still on disk")
	}
	if must[*model.Message](t)(s.DeletedMessage(ctx, "1x")).Text != "clementine" {
		t.Error("the text is not kept")
	}
}

// A message can be removed as soon as the database is open, so this must not come later.
func TestSearchForgetsFromTheStart(t *testing.T) {
	ctx := context.Background()
	w, err := openDB(driverName, nil, DBName, filepath.Join(t.TempDir(), "test.db"), false)
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	w.SetMaxOpenConns(1)
	if err = migrate(ctx, w); err != nil {
		t.Fatal(err)
	}
	if _, err = w.ExecContext(ctx, extraTables); err != nil {
		t.Fatal(err)
	}
	for range 2 { // the second time it is on already
		if err = secureSearch(ctx, w); err != nil {
			t.Fatal(err)
		}
		for _, index := range []string{"messages_fts", "transcripts_fts"} {
			var on int
			if err = w.QueryRowContext(ctx, `SELECT v FROM `+index+`_config WHERE k = 'secure-delete'`).Scan(&on); err != nil || on != 1 {
				t.Errorf("%s: secure-delete is %d, %v", index, on, err)
			}
		}
	}
}

func TestScrubSaysWhenTheJournalStays(t *testing.T) {
	s, ctx := open(t), context.Background()
	s.bg.Wait()
	dm(t, s, "whatsapp", "bob", "Bob")
	if _, err := s.w.ExecContext(ctx, `PRAGMA busy_timeout = 0`); err != nil {
		t.Fatal(err)
	}
	tx, err := s.r.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	var n int
	if err = tx.QueryRowContext(ctx, `SELECT count(*) FROM chats`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if err = s.Scrub(ctx); !errors.Is(err, errScrubBusy) {
		t.Errorf("with a reader: %v", err)
	}
	_ = tx.Rollback()
	if err = s.Scrub(ctx); err != nil {
		t.Errorf("without a reader: %v", err)
	}
}

func TestDeletedMessageOfAnAgent(t *testing.T) {
	s, ctx := open(t), context.Background()
	bob := dm(t, s, "whatsapp", "bob", "Bob")
	add(t, s, NewMessage{ID: "1", ChatID: bob.ID, SenderID: "bob", Text: model.MarkAgent("The report")})
	must[*model.Message](t)(s.MarkMessageDeleted(ctx, "1"))
	if was := must[*model.Message](t)(s.DeletedMessage(ctx, "1")); was.Text != "The report" || !was.Agent {
		t.Errorf("the mark is in the text: %+v", was)
	}
}
