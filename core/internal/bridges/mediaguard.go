package bridges

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"strings"
	"sync"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A file that was not stored (too large, or too little free disk space) still becomes part of
// the message, as an attachment with a state, so it is never a silent gap. The bridge thinks the
// upload worked and gets this address; the projection turns it into the state.
const refusedPrefix = "refused-"

var refusedWord = map[string]string{media.ReasonTooLarge: "toolarge", media.ReasonLowDisk: "lowdisk"}

// parseRefused reads what refuse made. ok is false for an ordinary media ID.
func parseRefused(fileID string) (reason, token string, ok bool) {
	rest, found := strings.CutPrefix(fileID, refusedPrefix)
	if !found {
		return "", "", false
	}
	word, token, _ := strings.Cut(rest, "-")
	for reason, w := range refusedWord {
		if w == word {
			if token == "0" {
				token = ""
			}
			return reason, token, true
		}
	}
	return "", "", false
}

// ErrMediaGone is what a retry says when the download cannot be started again from here.
var ErrMediaGone = media.ErrGone

type pendingMedia struct {
	cb   bridgev2.FileStreamCallback
	size int64
}

// mediaRetries keeps the means to fetch a file again, for files refused for lack of disk space.
// It lives in memory and holds the latest 200; after a restart a retry says ErrMediaGone.
type mediaRetries struct {
	mu    sync.Mutex
	items map[string]*pendingMedia
	order []string
}

const maxRetries = 200

func (r *mediaRetries) add(p *pendingMedia) string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	token := hex.EncodeToString(b)
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.items == nil {
		r.items = map[string]*pendingMedia{}
	}
	r.items[token] = p
	r.order = append(r.order, token)
	for len(r.order) > maxRetries {
		delete(r.items, r.order[0])
		r.order = r.order[1:]
	}
	return token
}

func (r *mediaRetries) get(token string) (*pendingMedia, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.items[token]
	return p, ok
}

func (r *mediaRetries) drop(token string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	delete(r.items, token)
}

// ingest runs a network download into the media store with the limits: a size the network
// reports is checked before anything is fetched, free disk space is checked, and a guard stops a
// download that turns out to be huge. The callback gets the *os.File itself: the connectors
// assert that type, so a wrapped writer would make them panic.
func (m *Manager) ingest(size int64, cb bridgev2.FileStreamCallback) (string, int64, *bridgev2.FileStreamResult, error) {
	if err := m.media.CheckSize(size, 0); err != nil {
		return "", 0, nil, err
	}
	if err := m.media.CheckRoom(size); err != nil {
		return "", 0, nil, err
	}
	tmp, err := m.media.TempFile()
	if err != nil {
		return "", 0, nil, err
	}
	defer func() {
		_ = tmp.Close()
		_ = os.Remove(tmp.Name())
	}()
	stop := m.guardDownload(tmp)
	res, err := cb(tmp)
	if refused := stop(); refused != nil {
		return "", 0, nil, refused
	}
	if err != nil {
		return "", 0, nil, err
	}
	if res == nil {
		return "", 0, nil, errors.New("upload callback returned no result")
	}
	path := tmp.Name()
	if res.ReplacementFile != "" {
		path = res.ReplacementFile
		defer os.Remove(res.ReplacementFile)
	}
	_ = tmp.Close()
	mid, n, err := m.media.PutFile(path)
	if err != nil {
		return "", 0, nil, err
	}
	return mid, n, res, nil
}

// guardEvery is how often a running download is measured.
var guardEvery = 200 * time.Millisecond

// guardDownload watches a file that is being written and closes it when it passes the cap or
// when the disk runs low, which makes the next write of the connector fail. The function it
// returns ends the watch and tells why the file was closed, if it was.
func (m *Manager) guardDownload(f *os.File) func() error {
	done, result := make(chan struct{}), make(chan error, 1)
	go func() {
		tick := time.NewTicker(guardEvery)
		defer tick.Stop()
		for {
			select {
			case <-done:
				result <- nil
				return
			case <-tick.C:
				st, err := f.Stat()
				if err != nil {
					continue // the connector closed it: the final check looks at the path
				}
				if err = m.media.CheckSize(st.Size(), 0); err == nil {
					err = m.media.CheckRoom(0)
				}
				if err != nil {
					_ = f.Close()
					result <- err
					return
				}
			}
		}
	}()
	return func() error {
		close(done)
		return <-result
	}
}

// refuse answers the bridge's upload with an address that stands for "not stored". Only a file
// refused for lack of disk space can be fetched again later, so only that one keeps its means.
func (m *Manager) refuse(r *media.Refusal, size int64, cb bridgev2.FileStreamCallback) id.ContentURIString {
	token := "0"
	if r.Reason == media.ReasonLowDisk && cb != nil {
		token = m.retries.add(&pendingMedia{cb: cb, size: size})
	}
	m.log.Warn().Str("reason", r.Reason).Int64("size", size).Msg("A file was not stored")
	return contentURI(refusedPrefix + refusedWord[r.Reason] + "-" + token)
}

// RetryMedia fetches a file that was not downloaded for lack of disk space again. On success the
// attachment of the message is replaced by the real one. The same limits apply again.
func (m *Manager) RetryMedia(ctx context.Context, messageID, ref string) (*model.Message, error) {
	if ref == "" {
		return nil, errors.New("Nothing to retry")
	}
	_, later := parseLater(ref)
	later = later || isAsk(ref) || isPage(ref) || isStory(ref) || isSpared(ref)
	p, ok := m.retries.get(ref)
	if !ok && !later {
		return nil, ErrMediaGone
	}
	msg, err := m.store.GetMessage(ctx, messageID)
	if err != nil {
		return nil, err
	}
	if isStory(ref) {
		return m.askStory(ctx, msg, ref)
	}
	if later {
		return m.askLater(ctx, msg, ref)
	}
	at := -1
	for i, a := range msg.Attachments {
		if a.RetryRef == ref {
			at = i
		}
	}
	if at < 0 {
		return nil, store.ErrNotFound
	}
	mid, n, res, err := m.ingest(p.size, p.cb)
	if err != nil {
		return nil, err
	}
	if err = m.store.PutMediaMeta(ctx, store.MediaMeta{ID: mid, Mime: res.MimeType, Name: res.FileName, Size: n}); err != nil {
		return nil, err
	}
	atts := append([]model.Attachment(nil), msg.Attachments...)
	a := atts[at]
	a.ID, a.State, a.RetryRef, a.Size = mid, "", "", n
	if a.Mime == "" || a.Mime == "application/octet-stream" {
		a.Mime = firstNonEmpty(res.MimeType, a.Mime)
	}
	atts[at] = a
	m.retries.drop(ref)
	return m.store.SetAttachments(ctx, messageID, atts)
}

// refusedAttachment is what the message shows for a file that was not stored.
func refusedAttachment(reason, token, kind, name string, info *event.FileInfo) model.Attachment {
	a := model.Attachment{Kind: kind, Name: name, State: reason, RetryRef: token, Mime: "application/octet-stream"}
	if info != nil {
		a.Size = int64(info.Size)
		if info.MimeType != "" {
			a.Mime = info.MimeType
		}
	}
	return a
}
