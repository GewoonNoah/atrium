package bridges

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/networkid"
	"maunium.net/go/mautrix/id"
	"maunium.net/go/mautrix/mediaproxy"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A connector with Connector.Later does not download files itself: it hands out an address and
// keeps what it needs to fetch the file in its own database. The message is there at once with an
// attachment that waits. Small files are fetched right after that, in the background; a large one
// waits until the person asks for it, today or after a restart. A file that left the servers is
// asked from the phone again.

// laterFrom is the size from which a file waits for a click.
const laterFrom = 25_000_000

const (
	laterPrefix = "later-"
	laterAtOnce = 12 // downloads side by side, per network

	// laterAsks is how many files wait for the phone side by side. Such a wait takes long and costs
	// nothing, so it has places of its own: a phone that is asleep holds up no other file.
	laterAsks = 24
	// laterOnServer is how long WhatsApp surely keeps a file. An older one often has to come from
	// the phone.
	laterOnServer = 14 * 24 * time.Hour
)

// laterPauses is how long to wait after each try that did not work. The first is short: a message
// can be here a moment before the connector has saved what it needs for the file.
var laterPauses = []time.Duration{200 * time.Millisecond, time.Second, 3 * time.Second, 10 * time.Second, 10 * time.Second}

// laterSure is how many times a network must say that a file is gone. The first time says little:
// when a file takes the place of another, the connector may not have saved the new one yet.
const laterSure = 3

func laterURI(mediaID networkid.MediaID) id.ContentURIString {
	return contentURI(laterPrefix + base64.RawURLEncoding.EncodeToString(mediaID))
}

func parseLater(fileID string) (networkid.MediaID, bool) {
	rest, ok := strings.CutPrefix(fileID, laterPrefix)
	if !ok {
		return nil, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(rest)
	return raw, err == nil && len(raw) > 0
}

// laterAge is how old a message must be before its files wait until someone looks at them. An
// import of years would otherwise fetch every photo.
const laterAge = 30 * 24 * time.Hour

// waitForEyes keeps the files of an old message for later.
func waitForEyes(atts []model.Attachment, ts int64) {
	if time.Since(time.UnixMilli(ts)) < laterAge {
		return
	}
	for i := range atts {
		if atts[i].State == model.MediaQueued {
			atts[i].State = model.MediaOnDemand
		}
	}
}

// laterState is what a file that is not here yet starts as.
func laterState(size int64) string {
	if size > laterFrom {
		return model.MediaOnDemand
	}
	return model.MediaQueued
}

// laterQueue fetches the files that wait, newest first. What waits is in the store, so nothing is
// lost when Atrium stops; this only remembers what was asked for and what failed.
type laterQueue struct {
	wake chan struct{}

	mu    sync.Mutex
	first []string        // message IDs a person asked for
	tries map[string]int  // by address
	again map[string]bool // failed before, and a person asked once more

	listening atomic.Bool // for a phone that did not answer, see whenPhoneIsBack
	missed    atomic.Bool // it did not answer once more after that

	better chan struct{} // slots for the better version of a file that is here, see swapMedia
	paging sync.Mutex    // one page of history at a time, see fetchPage
	// pagingLarge is the same for a page with a large file, which holds up only other large ones.
	pagingLarge sync.Mutex
}

func newLaterQueue() *laterQueue {
	return &laterQueue{wake: make(chan struct{}, 1), tries: map[string]int{}, again: map[string]bool{}, better: make(chan struct{}, laterAtOnce)}
}

func (q *laterQueue) kick(messageID string) {
	if messageID != "" {
		q.mu.Lock()
		q.first = append(q.first, messageID)
		q.mu.Unlock()
	}
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

func (q *laterQueue) takeFirst() []string {
	q.mu.Lock()
	defer q.mu.Unlock()
	ids := q.first
	q.first = nil
	return ids
}

func (q *laterQueue) hasFirst() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.first) > 0
}

func (q *laterQueue) failed(ref string) int {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.tries[ref]++
	return q.tries[ref]
}

func (q *laterQueue) tried(ref string) int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.tries[ref]
}

func (q *laterQueue) forget(ref string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	delete(q.tries, ref)
}

func (q *laterQueue) askAgain(ref string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.again[ref] = true
}

func (q *laterQueue) takeAgain(ref string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	again := q.again[ref]
	delete(q.again, ref)
	return again
}

// fetchLater runs for as long as the network does. Every time a place is free it looks again at
// what should come first: what a person asked for last is what they look at now.
func (m *Manager) fetchLater(ctx context.Context, nb *netBridge) {
	servers, phone := make(chan struct{}, laterAtOnce), make(chan struct{}, laterAsks)
	var busy, paused sync.Map // by message ID; paused has the time of the next try
	var asked []string        // by a person and not here yet, the last one first
	for {
		for _, id := range nb.mx.later.takeFirst() {
			paused.Delete(id)
			asked = slices.Insert(slices.DeleteFunc(asked, func(old string) bool { return old == id }), 0, id)
		}
		ids := slices.Clone(asked)
		if waiting, err := m.store.QueuedMedia(ctx, nb.network, 100); err == nil {
			ids = append(ids, waiting...)
		}
		full := map[chan struct{}]bool{} // for the rest of this round, or a later file would jump the queue
		for _, msgID := range ids {
			if len(full) == 2 {
				break
			}
			if _, running := busy.Load(msgID); running {
				continue
			}
			if until, ok := paused.Load(msgID); ok && time.Now().Before(until.(time.Time)) {
				continue
			}
			waits, slow := m.laterNeeds(ctx, nb, msgID)
			if !waits {
				asked = slices.DeleteFunc(asked, func(old string) bool { return old == msgID })
				continue
			}
			slots := servers
			if slow {
				slots = phone
			}
			if full[slots] {
				continue
			}
			select {
			case slots <- struct{}{}:
			default:
				full[slots] = true
				continue
			}
			if nb.mx.later.hasFirst() { // someone asked for a file meanwhile: start over with that one
				<-slots
				break
			}
			busy.Store(msgID, true)
			go func() {
				wait := m.fetchWaiting(ctx, nb, msgID)
				paused.Delete(msgID)
				if wait > 0 {
					paused.Store(msgID, time.Now().Add(wait))
					time.AfterFunc(wait, func() { nb.mx.later.kick("") })
				}
				busy.Delete(msgID)
				<-slots
				nb.mx.later.kick("")
			}()
		}
		select {
		case <-ctx.Done():
			return
		case <-nb.mx.later.wake:
		case <-time.After(time.Minute):
		}
	}
}

// retryFailed gives files that could not be fetched another chance once the account is back: without
// internet every try fails. They come in when someone looks at them.
func (mx *localMX) retryFailed() {
	if _, err := mx.m.store.RetryFailedMedia(mx.m.ctx, mx.network); err != nil && mx.m.ctx.Err() == nil {
		mx.log.Warn().Err(err).Msg("Could not look for files that failed")
	}
}

// swapMedia puts another file in the place of the one in a message. WhatsApp sends a photo in HD
// that way: first a small one, then the large one as an "edit". From then on the connector refuses
// the address of the small one, so a message that kept it would never show its photo.
func (mx *localMX) swapMedia(ctx context.Context, msgID string, next model.Attachment) error {
	for range 2 { // once more when the file came in between reading and writing
		msg, err := mx.m.store.GetMessage(ctx, msgID)
		if err != nil {
			return err
		}
		if len(msg.Attachments) != 1 || msg.Attachments[0].Kind != next.Kind {
			return nil
		}
		old := msg.Attachments[0]
		if old.State == "" && next.State != "" {
			// Keep what is here until the other one is in.
			if next.State == model.MediaQueued {
				go mx.fetchBetter(msgID, old.ID, next)
			}
			return nil
		}
		if old.RetryRef == "" {
			if old.ID == next.ID {
				return nil
			}
			_, err = mx.m.store.SetAttachments(ctx, msgID, []model.Attachment{next})
			return err
		}
		atts := []model.Attachment{next}
		waitForEyes(atts, msg.Timestamp)
		if _, err = mx.m.store.ReplaceAttachment(ctx, msgID, old.RetryRef, atts[0]); !errors.Is(err, store.ErrNotFound) {
			mx.later.kick("")
			return err
		}
	}
	return nil
}

// fetchBetter gets the new version of a file that is here and then takes the old one's place.
func (mx *localMX) fetchBetter(msgID, oldID string, next model.Attachment) {
	ctx := mx.m.ctx
	select {
	case mx.later.better <- struct{}{}:
		defer func() { <-mx.later.better }()
	case <-ctx.Done():
		return
	}
	mediaID, ok := parseLater(next.RetryRef)
	if !ok {
		return
	}
	nb := &netBridge{network: mx.network, br: mx.br, mx: mx}
	for _, wait := range laterPauses { // the connector saves the new version after this edit
		if !pause(ctx, wait) {
			return
		}
		got, err := mx.m.downloadLater(ctx, nb, mediaID, next.Size)
		if err != nil {
			mx.log.Debug().Err(err).Msg("The better version of a file is not here yet")
			continue
		}
		msg, err := mx.m.store.GetMessage(ctx, msgID)
		if err != nil || got.ID == oldID || len(msg.Attachments) != 1 || msg.Attachments[0].ID != oldID {
			return
		}
		next.ID, next.State, next.RetryRef, next.Size = got.ID, "", "", got.Size
		next.Mime = firstNonEmpty(got.Mime, next.Mime)
		if _, err = mx.m.store.SetAttachments(ctx, msgID, []model.Attachment{next}); err != nil {
			mx.log.Warn().Err(err).Msg("Could not save the better version of a file")
		}
		return
	}
}

// anyVersion is the address of a WhatsApp file without the part that says which version it is. An
// earlier Atrium kept the address of the small photo after the HD one took its place; this finds
// the one that is there now.
func anyVersion(network string, mediaID networkid.MediaID) networkid.MediaID {
	if network != "whatsapp" || len(mediaID) == 0 {
		return mediaID
	}
	p, err := waid.ParseMediaID(mediaID)
	if err != nil || p.Message == nil || len(p.Message.Version) == 0 {
		return mediaID
	}
	info := &types.MessageInfo{MessageSource: types.MessageSource{Chat: p.Message.Chat, Sender: p.Message.Sender}, ID: p.Message.ID}
	return waid.MakeMediaID(info, "", p.UserLogin, nil, p.PartID)
}

// laterNeeds says whether a message still has a file to fetch, and whether that likely takes an
// answer of the phone.
func (m *Manager) laterNeeds(ctx context.Context, nb *netBridge, msgID string) (waits, slow bool) {
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return false, false
	}
	for _, a := range msg.Attachments {
		if a.State != model.MediaQueued {
			continue
		}
		waits = true
		_, keys, _ := m.keysOf(ctx, nb, msg)
		switch {
		case keys != nil && addressEnded(keys.DirectPath):
			slow = true
		case keys != nil && !addressEnds(keys.DirectPath).IsZero(): // still on the servers
		case nb.network == "whatsapp" && time.Since(time.UnixMilli(msg.Timestamp)) > laterOnServer:
			slow = true
		case keys == nil && isAsk(a.RetryRef):
			slow = true
		}
	}
	return waits, slow
}

// fetchWaiting fetches the queued files of one message. It answers how long to wait before another
// try, 0 when there is nothing left to do.
func (m *Manager) fetchWaiting(ctx context.Context, nb *netBridge, msgID string) (wait time.Duration) {
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return 0
	}
	for _, a := range msg.Attachments {
		if a.State != model.MediaQueued {
			continue
		}
		if _, later := parseLater(a.RetryRef); !later && !isAsk(a.RetryRef) {
			continue
		}
		next, err := m.fetchFile(ctx, nb, msg, a)
		if ctx.Err() != nil {
			return 0
		}
		var refused *media.Refusal
		switch {
		case err == nil: // here, or the next round fetches it
		case errors.As(err, &refused):
			next.State = refused.Reason
		case errors.Is(err, bridgev2.ErrNotLoggedIn):
			wait = laterPauses[len(laterPauses)-1] // stays queued until the account is back
			continue
		case errors.Is(err, errPhoneSilent):
			next.State, next.Why = model.MediaFailed, model.WhyPhoneSilent
			defer m.whenPhoneIsBack(nb) // after it is saved as failed
		case errors.Is(err, errNotAFile):
			next.State = model.MediaGone
		default:
			gone, n := laterGone(err), nb.mx.later.failed(a.RetryRef)
			if n <= len(laterPauses) && (!gone || n < laterSure) {
				wait = max(wait, laterPauses[n-1])
				continue
			}
			if gone {
				next.State = model.MediaGone
				break
			}
			next.State = model.MediaFailed
		}
		if err != nil {
			m.log.Debug().Err(err).Str("network", nb.network).Str("state", next.State).Msg("A file was not downloaded")
		}
		nb.mx.later.forget(a.RetryRef)
		if _, err = m.store.ReplaceAttachment(ctx, msgID, a.RetryRef, next); err != nil && !errors.Is(err, store.ErrNotFound) {
			m.log.Warn().Err(err).Msg("Could not save a downloaded file")
		}
	}
	return wait
}

// laterGone says that asking again does not help.
func laterGone(err error) bool {
	var resp mautrix.RespError
	return errors.As(err, &resp) && resp.StatusCode == http.StatusNotFound && !resp.CanRetry
}

// downloadLater fetches one file from the network into the media store.
func (m *Manager) downloadLater(ctx context.Context, nb *netBridge, mediaID networkid.MediaID, size int64) (*store.MediaMeta, error) {
	dl, ok := nb.br.Network.(bridgev2.DirectMediableNetwork)
	if !ok {
		return nil, errors.New("this network cannot fetch a file later")
	}
	// Says that the phone may be asked for a file that left the servers.
	resp, err := dl.Download(ctx, mediaID, map[string]string{"com.beeper.interactive_download_request": "true"})
	if err != nil {
		return nil, err
	}
	return m.ingestFile(ctx, size, func(w io.Writer) (*bridgev2.FileStreamResult, error) {
		out := &bridgev2.FileStreamResult{}
		switch r := resp.(type) {
		case *mediaproxy.GetMediaResponseFile:
			f, ok := w.(*os.File)
			if !ok {
				return nil, errors.New("not a file")
			}
			meta, err := r.Callback(f)
			if meta != nil {
				out.MimeType, out.ReplacementFile = meta.ContentType, meta.ReplacementFile
			}
			return out, err
		case mediaproxy.GetMediaResponseWriter:
			out.MimeType = r.GetContentType()
			_, err := r.WriteTo(w)
			return out, err
		default:
			return nil, fmt.Errorf("unexpected answer %T", resp)
		}
	})
}

// ingestFile stores a file with what is known about it.
func (m *Manager) ingestFile(ctx context.Context, size int64, cb bridgev2.FileStreamCallback) (*store.MediaMeta, error) {
	mid, n, res, err := m.ingest(size, cb)
	if err != nil {
		return nil, err
	}
	meta := store.MediaMeta{ID: mid, Mime: res.MimeType, Name: res.FileName, Size: n}
	// Without a type a photo gets no thumbnail and is offered as a download. Only what is stored
	// gets the one of the bytes: the caller may know better from the message.
	kept := meta
	if kept.Mime == "" {
		kept.Mime = m.media.Sniff(mid)
	}
	return &meta, m.store.PutMediaMeta(ctx, kept)
}

// askLater puts a file in the queue because a person asked for it.
func (m *Manager) askLater(ctx context.Context, msg *model.Message, ref string) (*model.Message, error) {
	for _, a := range msg.Attachments {
		if a.RetryRef != ref {
			continue
		}
		nb, err := m.net(msg.Network)
		if err != nil {
			return nil, err
		}
		if a.State == model.MediaFailed || a.State == model.MediaGone {
			nb.mx.later.askAgain(ref)
		}
		if isPage(ref) || isSpared(ref) {
			return m.askPage(ctx, msg, a)
		}
		a.State, a.Why = model.MediaQueued, ""
		out, err := m.store.ReplaceAttachment(ctx, msg.ID, ref, a)
		if err == nil {
			nb.mx.later.forget(ref)
			nb.mx.later.kick(msg.ID)
		}
		return out, err
	}
	return nil, store.ErrNotFound
}

// avatarID is the stored file behind the address of a profile photo, empty when it shows nobody. The
// file is fetched when the connector only gave an address for later.
func (mx *localMX) avatarID(ctx context.Context, uri id.ContentURIString) string {
	mid := mediaIDFromURI(uri)
	mediaID, ok := parseLater(mid)
	if !ok {
		return mx.realPhoto(mid)
	}
	meta, err := mx.m.downloadLater(ctx, &netBridge{network: mx.network, br: mx.br, mx: mx}, mediaID, 0)
	if err != nil {
		mx.log.Debug().Err(err).Msg("Could not get a profile photo")
		return ""
	}
	return mx.realPhoto(meta.ID)
}
