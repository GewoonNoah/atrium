package main

import (
	"context"
	"path/filepath"
	"slices"
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// TestMoveToTheCloud goes the whole way: the real connectors here, the sealed line through the sync
// server, and the cloud in a process of its own.
func TestMoveToTheCloud(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	r, ts := newCloudRig(t)
	e := desk(t, r.sync, "alex")
	if err := e.CloudOn(ctx); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.UpsertAccount(ctx, "a1", store.AccountPatch{Network: "whatsapp", DisplayName: "Alex", State: model.StateConnected}); err != nil {
		t.Fatal(err)
	}
	mgr := bridges.NewManager(zerolog.Nop(), st, md, dir)
	client := &webaccess.Client{Log: zerolog.Nop(), Engine: e}
	send := &move.Sender{Log: zerolog.Nop(), Store: st, Media: md, Nets: mgr, Line: webaccess.NewLine(client), Dir: dir, Foreign: e.Skip}
	if err = send.Prepare(ctx); err != nil {
		t.Fatal(err)
	}
	if err = mgr.Start(ctx); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { defer close(done); send.Run() }()
	t.Cleanup(func() { cancel(); <-done; mgr.Stop(); _ = st.Close() })

	var h move.Host
	find := func() bool {
		found, _ := client.Sources(ctx)
		if len(found) == 1 {
			h = move.Host{ID: found[0].ID, Name: found[0].Name}
		}
		return len(found) == 1
	}
	until(t, "the cloud takes connections", find)
	list, err := send.Choices(ctx, h)
	if err != nil || len(list) != 1 || list[0].Network != "whatsapp" || list[0].Reason != "" {
		t.Fatalf("%+v %v", list, err)
	}
	if err = send.Start(ctx, h, []string{"whatsapp"}); err != nil {
		t.Fatal(err)
	}
	until(t, "the move is done", func() bool {
		s := send.Status()
		if s.Error != "" {
			t.Fatalf("%+v", s)
		}
		return slices.Equal(s.Moved, []string{"whatsapp"})
	})
	a, err := st.GetAccount(ctx, "a1")
	if err != nil || a.State != model.StateLoggedOut {
		t.Fatalf("%+v %v", a, err)
	}

	r.restart(t, ts) // and it is still there after an update of the service
	if c, err := e.KeepCloud(ctx); err != nil || c.State != proto.CloudOn {
		t.Fatalf("%+v %v", c, err)
	}
	until(t, "the cloud is back", find)
	if list, err = send.Choices(ctx, h); err != nil || len(list) != 0 {
		t.Fatalf("%+v %v", list, err)
	}
	r.stop()
	noPlain(t, r.dir, e)
	id := cloudID(e.WebLogin().UserID)
	v := folderVault(t, r, id, e)
	if raw, err := v.ReadFile(filepath.Join(r.dir, id, "sync", "credentials.json")); err != nil || len(raw) == 0 {
		t.Fatal(err)
	}
	there, err := store.OpenSealed(ctx, filepath.Join(r.dir, id, "atrium.db"), nil, v)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = there.Close() }()
	if a, err = there.GetAccount(ctx, "a1"); err != nil || a.DisplayName != "Alex" {
		t.Fatalf("%+v %v", a, err)
	}
}
