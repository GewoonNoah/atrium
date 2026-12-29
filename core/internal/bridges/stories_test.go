package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"go.mau.fi/mautrix-meta/pkg/messagix/responses"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

func TestParseTray(t *testing.T) {
	people, err := parseTray([]byte(`{"tray":[
		{"id":101,"reel_type":"user_reel","user":{"pk":101,"username":"noor","full_name":"Noor Films","fbid_v2":"17841400","profile_pic_url":"https://a.cdninstagram.com/noor.jpg"},"seen":1700000000.0},
		{"id":"102","seen":null,"user":{"username":"kai","full_name":""}},
		{"id":103,"muted":true,"user":{"username":"quiet"}},
		{"id":"highlight:9","reel_type":"highlight_reel","user":{"username":"x"}},
		{"id":104,"reel_type":"user_reel"}
	],"status":"ok"}`))
	if err != nil || len(people) != 2 {
		t.Fatalf("got %+v %v", people, err)
	}
	if p := people[0]; p.id != "101" || p.person != "17841400" || p.name != "Noor Films" || p.photo != "https://a.cdninstagram.com/noor.jpg" || p.seen.Unix() != 1700000000 {
		t.Errorf("first: %+v", p)
	}
	if p := people[1]; p.id != "102" || p.person != "" || p.name != "kai" || !p.seen.IsZero() {
		t.Errorf("second: %+v", p)
	}
	if _, err = parseTray([]byte("<html>sign in</html>")); err == nil {
		t.Error("a web page was taken for an answer")
	}
}

func TestToStory(t *testing.T) {
	var item responses.ReelItem
	if err := json.Unmarshal([]byte(`{"pk":"55","taken_at":1700000000,"video_duration":7.5,"caption":{"text":"Hi"},
		"image_versions2":{"candidates":[{"width":720,"height":1280,"url":"https://a.cdninstagram.com/p.jpg"}]},
		"video_versions":[{"width":480,"height":852,"url":"https://a.cdninstagram.com/s.mp4"},{"width":720,"height":1280,"url":"https://a.cdninstagram.com/b.mp4"}]}`), &item); err != nil {
		t.Fatal(err)
	}
	s, ok := toStory(&item)
	if !ok || !s.video || s.url != "https://a.cdninstagram.com/b.mp4" || s.seconds != 7.5 || s.text != "Hi" || s.id != "55" {
		t.Errorf("got %+v %v", s, ok)
	}
	if _, ok = toStory(nil); ok {
		t.Error("nothing became a story")
	}
}

func TestStoryURL(t *testing.T) {
	for raw, want := range map[string]bool{
		"https://scontent-ams2-1.cdninstagram.com/v/x.jpg?a=b": true, "https://video.xx.fbcdn.net/v.mp4": true,
		"http://scontent.cdninstagram.com/x.jpg": false, "https://cdninstagram.com.example.org/x": false, "https://127.0.0.1/x": false, "": false,
	} {
		if storyURL(raw) != want {
			t.Errorf("%q: got %v", raw, !want)
		}
	}
}

func TestCoverOf(t *testing.T) {
	v := func(w, h int, url string) responses.Candidates {
		return responses.Candidates{Width: w, Height: h, URL: url}
	}
	for name, c := range map[string]struct {
		versions []responses.Candidates
		want     string
	}{
		"the smallest that is sharp":  {[]responses.Candidates{v(1080, 1920, "xl"), v(720, 1280, "l"), v(480, 853, "m"), v(240, 427, "s")}, "m"},
		"not one that was cut":        {[]responses.Candidates{v(1080, 1920, "xl"), v(480, 480, "square")}, "xl"},
		"a small one if that is all":  {[]responses.Candidates{v(240, 427, "s"), v(320, 569, "m")}, "m"},
		"nothing without an address":  {[]responses.Candidates{v(480, 853, "")}, ""},
		"nothing when there are none": {nil, ""},
	} {
		if got := coverOf(c.versions); got != c.want {
			t.Errorf("%s: got %q", name, got)
		}
	}
}

type fakeStories struct {
	list  []storyPerson
	reels map[string][]story
	asked [][]string // the people of each request for stories
	err   error

	seenMu sync.Mutex
	seen   []string // person and story
	seeErr error
}

func (f *fakeStories) see(_ context.Context, person string, s story) error {
	f.seenMu.Lock()
	defer f.seenMu.Unlock()
	f.seen = append(f.seen, person+" "+s.id)
	return f.seeErr
}

func (f *fakeStories) told() []string {
	f.seenMu.Lock()
	defer f.seenMu.Unlock()
	return slices.Clone(f.seen)
}

func (f *fakeStories) people(context.Context) ([]storyPerson, error) { return f.list, f.err }
func (f *fakeStories) stories(_ context.Context, ids []string) (map[string][]story, error) {
	f.asked = append(f.asked, ids)
	if f.err != nil {
		return nil, f.err
	}
	out := map[string][]story{}
	for _, id := range ids {
		out[id] = slices.Clone(f.reels[id])
	}
	return out, nil
}

// storyServer stands for the servers with the files. It counts the requests for each path.
type storyServer struct {
	*httptest.Server
	mu   sync.Mutex
	hits map[string]int
}

func (s *storyServer) count(path string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hits[path]
}

func (s *storyServer) total() (n int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.hits {
		n += c
	}
	return n
}

func startStories(t *testing.T) *storyServer {
	srv := &storyServer{hits: map[string]int{}}
	srv.Server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		srv.mu.Lock()
		srv.hits[r.URL.Path]++
		srv.mu.Unlock()
		if strings.HasPrefix(r.URL.Path, "/gone") {
			w.WriteHeader(http.StatusGone)
			return
		}
		_, _ = w.Write([]byte("photo " + r.URL.Path))
	}))
	oldHosts, oldClient, oldPause := storyHosts, storyClient, storyPause
	storyHosts, storyClient, storyPause = []string{"127.0.0.1"}, srv.Client(), 0
	t.Cleanup(func() {
		srv.Close()
		storyHosts, storyClient, storyPause = oldHosts, oldClient, oldPause
	})
	return srv
}

// openStory asks for the file of a story and waits for what comes of it.
func openStory(t *testing.T, m *Manager, st *store.Store, msg *model.Message) model.Attachment {
	t.Helper()
	ctx := context.Background()
	if _, err := m.RetryMedia(ctx, msg.ID, msg.Attachments[0].RetryRef); err != nil {
		t.Fatal(err)
	}
	for range 500 {
		now, err := st.GetMessage(ctx, msg.ID)
		if err != nil {
			t.Fatal(err)
		}
		if a := now.Attachments[0]; a.State != model.MediaQueued {
			return a
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the story did not come")
	return model.Attachment{}
}

func TestStoriesComeAndGo(t *testing.T) {
	m, st, _, account := startFake(t)
	ctx := context.Background()
	srv := startStories(t)
	chat, err := m.storyChat(ctx, account)
	if err != nil || chat.Kind != model.KindStatus || !chat.ReadOnly {
		t.Fatalf("got %+v %v", chat, err)
	}
	now := time.Now().Truncate(time.Second)
	src := &fakeStories{
		list: []storyPerson{
			{id: "1", name: "Noor", person: "17841", photo: srv.URL + "/noor.jpg", latest: now.Add(-23 * time.Hour)},
			{id: "2", name: "Kai", latest: now.Add(-time.Hour), seen: now.Add(-time.Hour)},
		},
		reels: map[string][]story{
			"1": {{id: "a", at: now.Add(-23 * time.Hour), url: srv.URL + "/a.jpg", cover: srv.URL + "/a-small.jpg"}, {id: "old", at: now.Add(-25 * time.Hour), url: srv.URL + "/old.jpg"}},
			"2": {{id: "b", at: now.Add(-time.Hour), url: srv.URL + "/b.mp4", cover: srv.URL + "/b-small.jpg", video: true, seconds: 3}},
		},
	}
	for range 2 { // the second time everything is known
		if err = m.importStories(ctx, src, chat); err != nil {
			t.Fatal(err)
		}
	}
	if len(src.asked) != 1 || !slices.Equal(src.asked[0], []string{"2", "1"}) {
		t.Errorf("asked for %v: the newest come first, and nobody without news is asked for", src.asked)
	}
	if srv.total() != 1 || srv.count("/noor.jpg") != 1 {
		t.Errorf("only a profile photo comes in by itself, got %v", srv.hits)
	}
	if seen, _ := st.StatusSeen(ctx); len(seen) != 1 || seen["story:2"] != now.Add(-time.Hour).UnixMilli() {
		t.Errorf("seen on the phone: %v", seen)
	}
	msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
	if len(msgs) != 2 || msgs[0].Sender.Name != "Noor" || msgs[0].Sender.ID != "17841" || msgs[1].Sender.ID != "story:2" || msgs[1].Attachments[0].Kind != "video" {
		t.Fatalf("got %+v", msgs)
	}
	face := msgs[0].Sender.AvatarURL
	if face == "" || msgs[1].Sender.AvatarURL != "" {
		t.Errorf("profile photos: %q and %q", face, msgs[1].Sender.AvatarURL)
	}

	// A tile comes near the screen.
	a := msgs[0].Attachments[0]
	ref := strings.TrimPrefix(a.CoverURL, "/v1/media/")
	if a.State != model.MediaOnDemand || !m.IsCover(ref) {
		t.Fatalf("got %+v", a)
	}
	var cover string
	for range 2 {
		if cover, err = m.Cover(ctx, ref); err != nil {
			t.Fatal(err)
		}
	}
	if data, _ := m.media.Read(cover); string(data) != "photo /a-small.jpg" || srv.count("/a-small.jpg") != 1 || srv.count("/a.jpg") != 0 {
		t.Errorf("cover %q, requests %v", data, srv.hits)
	}
	if _, err = m.Cover(ctx, storyRef(msgs[0].ID, "999")); !errors.Is(err, store.ErrNotFound) {
		t.Errorf("asked for someone who did not post this: %v", err)
	}
	if unused, _ := st.UnusedMedia(ctx); len(unused) != 0 {
		t.Errorf("a cover counts as unused: %+v", unused)
	}

	// Someone opens it.
	got := openStory(t, m, st, msgs[0])
	if data, _ := m.media.Read(got.ID); got.State != "" || got.RetryRef != "" || got.CoverID != cover || string(data) != "photo /a.jpg" {
		t.Errorf("got %+v with %q", got, data)
	}

	if ch, _ := st.GetChat(ctx, chat.ID); ch.UnreadCount != 0 {
		t.Errorf("stories count as unread: %d", ch.UnreadCount)
	}
	if contacts, _ := st.ListContacts(ctx, "", 100); len(contacts) != 0 {
		t.Errorf("people with a story became contacts: %d", len(contacts))
	}
	if err = m.dropOldStories(ctx, chat.ID, now.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if msgs, _, _ = st.ListMessages(ctx, []string{chat.ID}, 0, 50); len(msgs) != 1 || msgs[0].Sender.Name != "Kai" {
		t.Errorf("after a day: %+v", msgs)
	}
	for what, id := range map[string]string{"photo": got.ID, "cover": cover, "profile photo": strings.TrimPrefix(face, "/v1/media/")} {
		if _, err = m.media.Read(id); err == nil {
			t.Errorf("the %s of a story that is over is still here", what)
		}
	}
	src.err = errors.New("no")
	if err = m.importStories(ctx, src, chat); err == nil {
		t.Error("the problem was not reported")
	}
}

func TestStoryAddressesAfterRestart(t *testing.T) {
	m, st, _, account := startFake(t)
	ctx := context.Background()
	srv := startStories(t)
	chat, err := m.storyChat(ctx, account)
	if err != nil {
		t.Fatal(err)
	}
	src := &fakeStories{reels: map[string][]story{}}
	now := time.Now()
	for i, id := range []string{"1", "2", "3"} {
		src.list = append(src.list, storyPerson{id: id, name: id})
		src.reels[id] = []story{{id: "s" + id, at: now.Add(-time.Duration(i) * time.Minute), url: srv.URL + "/" + id + ".jpg", cover: srv.URL + "/c" + id + ".jpg"}}
	}
	if err = m.importStories(ctx, src, chat); err != nil {
		t.Fatal(err)
	}
	msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50) // 3, 2, 1
	coverRef := func(i int) string { return strings.TrimPrefix(msgs[i].Attachments[0].CoverURL, "/v1/media/") }
	m.stories.source = func(context.Context, string) (storySource, error) { return src, nil }

	m.stories.files, src.asked = nil, nil // a restart
	delete(src.reels, "2")                // removed by who posted it
	var wg sync.WaitGroup
	errs := make([]error, 3)
	for i := range msgs {
		wg.Go(func() { _, errs[i] = m.Cover(ctx, coverRef(i)) })
	}
	wg.Wait()
	if len(src.asked) != 1 || len(src.asked[0]) != 3 {
		t.Errorf("asked %v: one request does for all tiles", src.asked)
	}
	if errs[0] != nil || !errors.Is(errs[1], errStoryGone) || errs[2] != nil {
		t.Errorf("got %v", errs)
	}
	if a := openStory(t, m, st, msgs[1]); a.State != model.MediaGone || a.RetryRef != "" || len(src.asked) != 1 {
		t.Errorf("a story that was removed: %+v after %v", a, src.asked)
	}

	// An address stopped working: a new one is asked for, once.
	f := m.stories.files[msgs[0].ID]
	f.url, f.asked = srv.URL+"/gone.jpg", now.Add(-time.Hour)
	m.stories.files[msgs[0].ID] = f
	if a := openStory(t, m, st, msgs[0]); a.State != "" || a.ID == "" || len(src.asked) != 2 {
		t.Errorf("got %+v after %v", a, src.asked)
	}

	// Without an answer it can be tried again, and Instagram is not asked for every tile.
	m.stories.files, src.asked, src.err = nil, nil, errors.New("no")
	for range 3 {
		if a := openStory(t, m, st, msgs[2]); a.State != model.MediaFailed || a.RetryRef == "" {
			t.Errorf("got %+v", a)
		}
	}
	if len(src.asked) != 1 {
		t.Errorf("asked %d times", len(src.asked))
	}
}

func TestStoriesAreNotAskedOften(t *testing.T) {
	var k storyKeeper
	now := time.Now()
	for i, c := range []struct {
		after time.Duration
		want  bool
	}{{0, true}, {time.Minute, false}, {storyEvery, true}} {
		if got := k.due("a", storyEvery, now.Add(c.after)); got != c.want {
			t.Errorf("%d: got %v", i, got)
		}
	}
	if !k.due("b", storyEvery, now) {
		t.Error("one account holds up another")
	}
}
