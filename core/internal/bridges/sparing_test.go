package bridges

import (
	"context"
	"testing"
	"time"

	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/event"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
)

const mb = 1_000_000

// importFiles imports six older messages with files of these sizes, and gives the ID of each by its number.
func importFiles(t *testing.T, sizes map[int]int64) (*Manager, *serverNet, func(nr int) string) {
	t.Helper()
	m, net := startServer(t, Connector{HistoryPause: time.Millisecond}, map[networkid.PortalID]int{"anna": 6})
	net.has(sizes)
	start(t, m)
	networkIs(t, m, "the end", ended)
	ctx := context.Background()
	chats, err := m.store.HistoryChats(ctx, "signal")
	if err != nil || len(chats) != 1 {
		t.Fatal(chats, err)
	}
	msgs, _, err := m.store.ListMessages(ctx, []string{chats[0].ID}, 0, 50)
	if err != nil || len(msgs) != 7 {
		t.Fatalf("%d messages, %v", len(msgs), err)
	}
	return m, net, func(nr int) string { return msgs[nr-1].ID }
}

// ask is what the app does when someone gets to a file.
func ask(t *testing.T, m *Manager, id string) {
	t.Helper()
	_, a := attachmentOf(t, m, id)
	if msg, err := m.RetryMedia(context.Background(), id, a.RetryRef); err != nil || msg.Attachments[0].State != model.MediaQueued {
		t.Fatalf("got %+v %v", msg, err)
	}
}

// arrives waits until a file that someone asked for is here, or will not come.
func arrives(t *testing.T, m *Manager, id string) model.Attachment {
	t.Helper()
	return eventually(t, "an end", func() (model.Attachment, bool) {
		_, a := attachmentOf(t, m, id)
		return a, a.State != model.MediaQueued
	})
}

func look(t *testing.T, m *Manager, id string) model.Attachment {
	t.Helper()
	ask(t, m, id)
	return arrives(t, m, id)
}

func questions(net *serverNet) int {
	net.mu.Lock()
	defer net.mu.Unlock()
	return net.asked["anna"]
}

func TestALargeFileOfAnImportWaitsUntilSomeoneLooks(t *testing.T) {
	sizes := map[int]int64{1: mb / 2, 3: 5 * mb, 4: 6 * mb, 5: 50 * mb, 6: 7 * mb}
	m, net, id := importFiles(t, sizes)
	if _, small := attachmentOf(t, m, id(1)); small.ID == "" || net.fetched.Load() != 1 {
		t.Fatalf("a small file did not come along: %+v, %d fetched", small, net.fetched.Load())
	}
	for _, nr := range []int{3, 4, 5, 6} {
		if _, a := attachmentOf(t, m, id(nr)); a.ID != "" || a.State != model.MediaOnDemand || a.Size != sizes[nr] || a.Kind != "video" || a.Mime != "video/mp4" || a.RetryRef == "" {
			t.Fatalf("message %d: %+v", nr, a)
		}
	}
	before := questions(net)

	// Looking at one brings those around it along, except a large one, and nothing that is here.
	if a := look(t, m, id(4)); a.ID == "" || a.State != "" || a.RetryRef != "" || a.Kind != "video" {
		t.Errorf("after looking at it: %+v", a)
	}
	for nr, comes := range map[int]bool{3: true, 5: false, 6: true} {
		if _, a := attachmentOf(t, m, id(nr)); (a.State == "") != comes || (a.ID != "") != comes {
			t.Errorf("message %d: %+v", nr, a)
		}
	}
	if asked := questions(net) - before; asked != 1 || net.fetched.Load() != 1+3 {
		t.Errorf("%d questions, %d files", asked, net.fetched.Load())
	}
	if a := look(t, m, id(5)); a.ID == "" || net.fetched.Load() != 1+4 {
		t.Errorf("the large one: %+v, %d files", a, net.fetched.Load())
	}
}

func TestFilesThatAreSeenTogetherTakeOneQuestion(t *testing.T) {
	m, net, id := importFiles(t, map[int]int64{2: 5 * mb, 3: 5 * mb, 4: 6 * mb})
	before := questions(net)
	for nr := 2; nr <= 4; nr++ {
		ask(t, m, id(nr))
	}
	for nr := 2; nr <= 4; nr++ {
		if a := arrives(t, m, id(nr)); a.ID == "" {
			t.Errorf("message %d: %+v", nr, a)
		}
	}
	if asked := questions(net) - before; asked != 1 || net.fetched.Load() != 3 {
		t.Errorf("%d questions, %d files", asked, net.fetched.Load())
	}
}

func TestALargeFileHoldsUpNoOther(t *testing.T) {
	m, net, id := importFiles(t, map[int]int64{3: 5 * mb, 4: 50 * mb})
	net.slow = make(chan struct{})
	ask(t, m, id(4))
	eventually(t, "the question", func() (bool, bool) { return true, questions(net) > 3 })
	if a := look(t, m, id(3)); a.ID == "" {
		t.Errorf("next to a large one: %+v", a)
	}
	if _, a := attachmentOf(t, m, id(4)); a.State != model.MediaQueued {
		t.Errorf("the large one: %+v", a)
	}
	close(net.slow)
	if a := arrives(t, m, id(4)); a.ID == "" {
		t.Errorf("in the end: %+v", a)
	}
}

func TestAFileThatHasAnotherSizeNowStillComes(t *testing.T) {
	m, net, id := importFiles(t, map[int]int64{4: 5 * mb})
	net.has(map[int]int64{4: 5*mb + 1})
	if a := look(t, m, id(4)); a.ID == "" {
		t.Errorf("got %+v", a)
	}
}

func TestAFileThatDoesNotCome(t *testing.T) {
	m, net, id := importFiles(t, map[int]int64{4: 5 * mb})
	// The message is there without its file, next to one that nobody asks for.
	net.has(map[int]int64{3: 2000 * mb})
	if a := look(t, m, id(4)); a.State != model.MediaFailed || a.RetryRef == "" || net.fetched.Load() != 0 {
		t.Errorf("without the file: %+v, %d files", a, net.fetched.Load())
	}
	net.has(map[int]int64{4: 5 * mb})
	net.offline.Store(true)
	if a := look(t, m, id(4)); a.State != model.MediaFailed || a.RetryRef == "" {
		t.Errorf("without a connection: %+v", a)
	}
	net.offline.Store(false)
	m.media.SetLimits(0, 1<<62)
	if a := look(t, m, id(4)); a.State != media.ReasonLowDisk || !isSpared(a.RetryRef) {
		t.Errorf("without room on the disk: %+v", a)
	}
	m.media.SetLimits(0, 1)
	if a := look(t, m, id(4)); a.ID == "" {
		t.Errorf("in the end: %+v", a)
	}
}

func TestAFileOfAMessageThatIsGone(t *testing.T) {
	m, net, id := importFiles(t, map[int]int64{4: 5 * mb})
	net.mu.Lock()
	net.gone = 4
	net.mu.Unlock()
	for range laterSure - 1 {
		if a := look(t, m, id(4)); a.State != model.MediaFailed {
			t.Errorf("it gave up at once: %+v", a)
		}
	}
	if a := look(t, m, id(4)); a.State != model.MediaGone || a.RetryRef != "" {
		t.Errorf("got %+v", a)
	}
}

func TestAFileIsAskedAgainAfterARestart(t *testing.T) {
	m, _, id := importFiles(t, map[int]int64{1: mb / 2, 4: 5 * mb})
	ctx := context.Background()
	_, a := attachmentOf(t, m, id(4))
	a.State = model.MediaQueued
	if _, err := m.store.SetAttachments(ctx, id(4), []model.Attachment{a}); err != nil {
		t.Fatal(err)
	}
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	m.markLostFiles(ctx, nb)
	if _, a = attachmentOf(t, m, id(4)); a.State != model.MediaOnDemand || !isSpared(a.RetryRef) {
		t.Errorf("got %+v", a)
	}
}

func TestOnlyLargeFilesOfAnImportWait(t *testing.T) {
	ctx, mx := context.Background(), &localMX{}
	if mx.spares(ctx, "!a:x", 50*mb) {
		t.Error("without an import")
	}
	mx.spare("!a:x", true)
	if !mx.spares(ctx, "!a:x", 50*mb) || mx.spares(ctx, "!a:x", mb/2) || mx.spares(ctx, "!a:x", -1) || mx.spares(ctx, "!b:x", 50*mb) || mx.spares(ctx, "", 50*mb) {
		t.Error("during an import of !a:x")
	}
	// A question for one file leaves all others, also when an import of the chat is running.
	asking := context.WithValue(ctx, wantedFiles{}, func(size int64) bool { return size == 50*mb })
	if mx.spares(asking, "!a:x", 50*mb) || !mx.spares(asking, "!a:x", mb/2) || mx.spares(asking, "!a:x", 0) || mx.spares(asking, "", mb) {
		t.Error("while someone looks at a file")
	}
	mx.spare("!a:x", false)
	if mx.spares(ctx, "!a:x", 50*mb) {
		t.Error("after it")
	}
	preview := mx.previews(&event.MessageEventContent{BeeperLinkPreviews: []*event.BeeperLinkPreview{{
		MatchedURL: "https://example.com", LinkPreview: event.LinkPreview{Title: "Example", ImageURL: sparedURI(5 * mb)},
	}}})
	if len(preview) != 1 || preview[0].ImageURL != "" {
		t.Errorf("a preview with a photo that is not here: %+v", preview)
	}
}

// Telegram's connector keeps the address of every file, and would hand out "not fetched" again.
func TestTelegramForgetsWhereAFileIsNot(t *testing.T) {
	m, _ := startServer(t, Connector{HistoryPause: time.Hour}, map[networkid.PortalID]int{"anna": 1})
	ctx := context.Background()
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	here := contentURI("0123")
	for _, q := range []string{
		`CREATE TABLE telegram_file (id TEXT PRIMARY KEY, mxc TEXT NOT NULL)`,
		`INSERT INTO telegram_file VALUES ('1', '` + string(sparedURI(5*mb)) + `'), ('2', '` + string(here) + `'), ('3', '` + string(sparedURI(mb)) + `')`,
	} {
		if _, err = nb.db.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	if err = (&netBridge{network: "telegram", db: nb.db}).forgetSpared(ctx); err != nil {
		t.Fatal(err)
	}
	var left string
	if err = nb.db.QueryRow(ctx, `SELECT group_concat(id) FROM telegram_file`).Scan(&left); err != nil || left != "2" {
		t.Errorf("left: %q %v", left, err)
	}
}
