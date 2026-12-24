package bridges

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// The files of Instagram stories come when someone looks: a small cover for the page once its tile
// is near the screen, and the photo or video itself when the story is opened. The addresses of
// those files are only kept in memory. After a restart, or when one stopped working, Atrium asks
// Instagram for them again, for several people in one request.

const (
	storyIDPrefix = "mstory"

	storyCovers     = 6 // covers side by side
	storyDownloads  = 3 // photos and videos side by side
	storyCoverWait  = 30 * time.Second
	storyFileWait   = 5 * time.Minute
	storyAskAgain   = time.Minute // after Instagram gave no answer
	storyFresh      = time.Minute // an address this new does not get better by asking again
	storyMessageMax = 1000
)

// storyPause is the least time between two requests for stories.
var storyPause = 2 * time.Second

var (
	errAddressOver = errors.New("the address of a story no longer works")
	errStoryGone   = errors.New("the story is no longer there")
	errStoryWait   = errors.New("Instagram gave no answer a moment ago") //nolint:staticcheck // a name
)

type storyFile struct {
	story
	asked time.Time // when Instagram gave the address
}

type storyFiles struct {
	filesMu  sync.Mutex
	files    map[string]storyFile // by message ID; without an address when the story is gone
	silentAt map[string]time.Time // account ID to when Instagram gave no answer

	asking  sync.Mutex // one request for stories at a time
	askedAt time.Time

	saving   sync.Mutex // a cover and a file that come in together do not undo each other
	fetching sync.Map   // message IDs
	covers   singleflight.Group

	slotsOnce sync.Once
	coverSlot chan struct{}
	fileSlot  chan struct{}

	source func(ctx context.Context, accountID string) (storySource, error) // replaced in tests
}

func (f *storyFiles) slots() (covers, files chan struct{}) {
	f.slotsOnce.Do(func() {
		f.coverSlot, f.fileSlot = make(chan struct{}, storyCovers), make(chan struct{}, storyDownloads)
	})
	return f.coverSlot, f.fileSlot
}

func storyMessage(accountID, storyID string) string {
	return storyIDPrefix + hashID(accountID, storyID)
}

// storyRef asks for the files of a story: its message, and whose story it is at Instagram.
func storyRef(msgID, person string) string { return msgID + "." + person }

func isStory(ref string) bool {
	return strings.HasPrefix(ref, storyIDPrefix) && strings.Contains(ref, ".")
}

// storyMessages are the stories of an account that are here.
func (m *Manager) storyMessages(ctx context.Context, chatID string) ([]*model.Message, error) {
	var all []*model.Message
	for before := int64(0); len(all) < storyMessageMax; {
		msgs, more, err := m.store.ListMessages(ctx, []string{chatID}, before, 200)
		if err != nil {
			return nil, err
		}
		all = append(all, msgs...)
		if !more || len(msgs) == 0 {
			break
		}
		before = msgs[0].Timestamp // the oldest of this page
	}
	return all, nil
}

// askStories asks for the stories of some people and remembers where their files are.
func (m *Manager) askStories(ctx context.Context, src storySource, accountID string, ids []string) (map[string][]story, error) {
	f := &m.stories.storyFiles
	f.asking.Lock()
	defer f.asking.Unlock()
	return m.askStoriesNow(ctx, src, accountID, ids)
}

func (m *Manager) askStoriesNow(ctx context.Context, src storySource, accountID string, ids []string) (map[string][]story, error) {
	f := &m.stories.storyFiles
	if wait := time.Until(f.askedAt.Add(storyPause)); wait > 0 && !sleep(ctx, wait) {
		return nil, ctx.Err()
	}
	found, err := src.stories(ctx, ids)
	f.askedAt = time.Now()
	f.filesMu.Lock()
	defer f.filesMu.Unlock()
	if f.files == nil {
		f.files, f.silentAt = map[string]storyFile{}, map[string]time.Time{}
	}
	if err != nil {
		if ctx.Err() == nil {
			f.silentAt[accountID] = f.askedAt
		}
		return nil, err
	}
	delete(f.silentAt, accountID)
	for id, old := range f.files {
		if f.askedAt.Sub(old.asked) >= storyLife {
			delete(f.files, id)
		}
	}
	for _, list := range found {
		for _, s := range list {
			f.files[storyMessage(accountID, s.id)] = storyFile{s, f.askedAt}
		}
	}
	return found, nil
}

func (f *storyFiles) known(msgID string, after time.Time) (storyFile, bool) {
	f.filesMu.Lock()
	defer f.filesMu.Unlock()
	s, ok := f.files[msgID]
	return s, ok && s.asked.After(after)
}

// storyAddress answers where the files of a story are, as Instagram said later than after.
func (m *Manager) storyAddress(ctx context.Context, msg *model.Message, ref string, after time.Time) (storyFile, error) {
	f := &m.stories.storyFiles
	answer := func(s storyFile) (storyFile, error) {
		if s.url == "" {
			return s, errStoryGone
		}
		return s, nil
	}
	if s, ok := f.known(msg.ID, after); ok {
		return answer(s)
	}
	f.asking.Lock()
	defer f.asking.Unlock()
	if s, ok := f.known(msg.ID, after); ok { // it came along with another one
		return answer(s)
	}
	chat, err := m.store.GetChat(ctx, msg.ChatID)
	if err != nil {
		return storyFile{}, err
	}
	f.filesMu.Lock()
	silent := time.Since(f.silentAt[chat.AccountID]) < storyAskAgain
	f.filesMu.Unlock()
	if silent {
		return storyFile{}, errStoryWait
	}
	src, err := m.storySource(ctx, chat.AccountID)
	if err != nil {
		return storyFile{}, err
	}
	// The tiles around this one need the same, so they go in the same request.
	msgs, err := m.storyMessages(ctx, chat.ID)
	if err != nil {
		return storyFile{}, err
	}
	_, person, _ := strings.Cut(ref, ".")
	people := []string{person}
	slices.SortFunc(msgs, func(a, b *model.Message) int { return int(b.Timestamp - a.Timestamp) })
	for _, other := range msgs {
		_, id, ok := strings.Cut(refOf(other), ".")
		if _, known := f.known(other.ID, time.Time{}); ok && !known && len(people) < storyBatch && !slices.Contains(people, id) {
			people = append(people, id)
		}
	}
	if _, err = m.askStoriesNow(ctx, src, chat.AccountID, people); err != nil {
		return storyFile{}, err
	}
	f.filesMu.Lock()
	for _, other := range msgs {
		// What Instagram no longer mentions is gone, and is not asked for again.
		_, id, ok := strings.Cut(refOf(other), ".")
		if ok && slices.Contains(people, id) && f.files[other.ID].asked.Before(f.askedAt) {
			f.files[other.ID] = storyFile{asked: f.askedAt}
		}
	}
	s, ok := f.files[msg.ID]
	f.filesMu.Unlock()
	if !ok {
		return storyFile{}, errStoryGone
	}
	return answer(s)
}

// refOf is the storyRef of a message that still misses a file, or empty.
func refOf(msg *model.Message) string {
	if len(msg.Attachments) == 0 {
		return ""
	}
	a := msg.Attachments[0]
	if isStory(a.RetryRef) {
		return a.RetryRef
	}
	if id := strings.TrimPrefix(a.CoverURL, "/v1/media/"); a.CoverID == "" && isStory(id) {
		return id
	}
	return ""
}

func (m *Manager) storySource(ctx context.Context, accountID string) (storySource, error) {
	if m.stories.source != nil {
		return m.stories.source(ctx, accountID)
	}
	_, ul, err := m.connectedLogin(ctx, accountID)
	if err != nil {
		return nil, err
	}
	if src := instagramStories(ul); src != nil {
		return src, nil
	}
	return nil, errors.New("this account cannot ask for stories")
}

// withStory runs get with the addresses of a story, and once more with new ones when those it had
// no longer work.
func (m *Manager) withStory(ctx context.Context, msg *model.Message, ref string, get func(story) error) error {
	s, err := m.storyAddress(ctx, msg, ref, time.Time{})
	if err != nil {
		return err
	}
	if err = get(s.story); !errors.Is(err, errAddressOver) {
		return err
	}
	if time.Since(s.asked) < storyFresh {
		return errStoryGone
	}
	if s, err = m.storyAddress(ctx, msg, ref, s.asked); err != nil {
		return err
	}
	if err = get(s.story); errors.Is(err, errAddressOver) {
		return errStoryGone
	}
	return err
}

// IsCover says that an ID in a media address is the cover of a story and not a stored file.
func (m *Manager) IsCover(id string) bool { return isStory(id) }

// Cover answers the stored file of a cover, which it fetches the first time.
func (m *Manager) Cover(ctx context.Context, ref string) (string, error) {
	msgID, _, _ := strings.Cut(ref, ".")
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return "", err
	}
	if len(msg.Attachments) == 0 || msg.Attachments[0].CoverURL != model.MediaURL(ref) {
		return "", store.ErrNotFound
	}
	a := msg.Attachments[0]
	if a.CoverID != "" && m.media.Has(a.CoverID) {
		return a.CoverID, nil
	}
	if a.Kind == "image" && a.State == "" && m.media.Has(a.ID) {
		return a.ID, nil
	}
	// Not with ctx: someone else may wait for it too, and it is of use later.
	got := m.stories.covers.DoChan(ref, func() (any, error) { return m.fetchCover(msg, ref) })
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case r := <-got:
		if r.Err != nil {
			m.log.Debug().Err(r.Err).Msg("No cover of a story")
			return "", r.Err
		}
		return r.Val.(string), nil
	}
}

func (m *Manager) fetchCover(msg *model.Message, ref string) (mid string, err error) {
	ctx, cancel := context.WithTimeout(m.ctx, storyCoverWait)
	defer cancel()
	slots, _ := m.stories.slots()
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		return "", ctx.Err()
	}
	err = m.withStory(ctx, msg, ref, func(s story) (err error) {
		mid, err = m.storyPhoto(ctx, s.cover, "cover")
		return err
	})
	if err != nil {
		return "", err
	}
	m.stories.saving.Lock()
	defer m.stories.saving.Unlock()
	return mid, m.store.SetCover(ctx, msg.ID, mid)
}

// askStory fetches the photo or video of a story because someone opens it.
func (m *Manager) askStory(ctx context.Context, msg *model.Message, ref string) (*model.Message, error) {
	if len(msg.Attachments) == 0 || msg.Attachments[0].RetryRef != ref {
		return nil, store.ErrNotFound
	}
	if _, busy := m.stories.fetching.LoadOrStore(msg.ID, true); busy {
		return msg, nil
	}
	out, err := m.saveStory(ctx, msg.ID, ref, func(a *model.Attachment) { a.State, a.Why = model.MediaQueued, "" })
	if err != nil {
		m.stories.fetching.Delete(msg.ID)
		return nil, err
	}
	go m.fetchStoryFile(msg, ref)
	return out, nil
}

func (m *Manager) fetchStoryFile(msg *model.Message, ref string) {
	defer m.stories.fetching.Delete(msg.ID)
	_, slots := m.stories.slots()
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-m.ctx.Done():
		return
	}
	ctx, cancel := context.WithTimeout(m.ctx, storyFileWait)
	defer cancel()
	var mid string
	var size int64
	err := m.withStory(ctx, msg, ref, func(s story) (err error) {
		mid, size, err = m.fetchStory(ctx, s)
		return err
	})
	if m.ctx.Err() != nil {
		return // it is asked for again after a restart
	}
	var refused *media.Refusal
	done := func(a *model.Attachment) {
		switch {
		case err == nil:
			a.ID, a.Size, a.State, a.RetryRef = mid, size, "", ""
		case errors.As(err, &refused):
			a.State = refused.Reason
		case errors.Is(err, errStoryGone):
			a.State, a.RetryRef = model.MediaGone, ""
		default:
			a.State = model.MediaFailed
		}
	}
	if err != nil {
		m.log.Debug().Err(err).Msg("A story was not downloaded")
	}
	m.stories.fetching.Delete(msg.ID) // before the app hears of it, so it can ask again
	if _, err := m.saveStory(m.ctx, msg.ID, ref, done); err != nil && !errors.Is(err, store.ErrNotFound) {
		m.log.Warn().Err(err).Msg("Could not save a story")
	}
}

// saveStory changes the attachment of a story as it is now.
func (m *Manager) saveStory(ctx context.Context, msgID, ref string, change func(*model.Attachment)) (*model.Message, error) {
	m.stories.saving.Lock()
	defer m.stories.saving.Unlock()
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return nil, err
	}
	if len(msg.Attachments) == 0 || msg.Attachments[0].RetryRef != ref {
		return nil, store.ErrNotFound
	}
	a := msg.Attachments[0]
	change(&a)
	return m.store.ReplaceAttachment(ctx, msgID, ref, a)
}
