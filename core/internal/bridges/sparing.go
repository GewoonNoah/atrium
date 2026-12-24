package bridges

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// A connector without Connector.Later downloads the files of a message before it hands the message over.
// For an import of years that would be every video ever sent. So while one runs, a file of some size stays
// where it is: the connector gets an address that stands for "not fetched", and the message is here
// without it. When someone looks at it, Atrium asks the network for the page with that message once more,
// and takes the file that time.

const (
	sparedPrefix = "spared-"
	// sparedFrom is the size from which a file waits. Most photos and voice messages are smaller and come
	// along: by the time the connector asks where to put a file, a small one is mostly here.
	sparedFrom = 1_000_000
	// sparedNear is how many messages around the one that someone looks at are looked through for other files
	// that wait. Those up to sparedAlong come along: they are what someone who scrolls on sees next.
	sparedNear  = 10
	sparedAlong = 10_000_000
	// sparedPage is how many messages that takes: a network also counts what Atrium does not show.
	sparedPage = 20
	// sparedSpeed is what a slow connection does in a second, to know how long a page may take.
	sparedSpeed = 100_000
)

// spare turns it on or off for the messages that come in for a room.
func (mx *localMX) spare(room string, on bool) {
	if on {
		mx.sparing.Store(id.RoomID(room), true)
	} else {
		mx.sparing.Delete(id.RoomID(room))
	}
}

// wantedFiles is the key of a question for a page (see pageWith) that says of which size a file is wanted.
// A connector tells no more about a file than that when it asks where to put it.
type wantedFiles struct{}

// spares says whether a file stays where it is.
func (mx *localMX) spares(ctx context.Context, room id.RoomID, size int64) bool {
	if room == "" || size <= 0 {
		return false // not of a message, or the network does not say how large it is
	}
	if wanted, asked := ctx.Value(wantedFiles{}).(func(size int64) bool); asked {
		return !wanted(size)
	}
	_, importing := mx.sparing.Load(room)
	return importing && size >= sparedFrom
}

func sparedURI(size int64) id.ContentURIString {
	return contentURI(fmt.Sprintf("%s%d-%s", sparedPrefix, size, randomID()))
}

func parseSpared(fileID string) (size int64, ok bool) {
	rest, ok := strings.CutPrefix(fileID, sparedPrefix)
	if !ok {
		return 0, false
	}
	digits, _, _ := strings.Cut(rest, "-")
	size, err := strconv.ParseInt(digits, 10, 64)
	return size, err == nil
}

func isSpared(ref string) bool {
	_, ok := parseSpared(ref)
	return ok
}

// fetchSpared gets a file that was left where it is, for fetchPage. What waits in the messages around it
// comes along, but not with a large one: that would hold it up.
func (m *Manager) fetchSpared(ctx context.Context, nb *netBridge, msg *model.Message, a model.Attachment) {
	own, _ := parseSpared(a.RetryRef)
	sizes, until := []int64{own}, msg.Timestamp
	if own <= laterFrom {
		near, err := m.store.PageMessages(ctx, []string{msg.ChatID}, 0, 0, msg.Timestamp, sparedNear)
		if err != nil {
			m.log.Warn().Err(err).Msg("Could not look for other files that wait")
		}
		for _, other := range near.Messages {
			until = max(until, other.Timestamp)
			for _, waiting := range other.Attachments {
				if size, spared := parseSpared(waiting.RetryRef); spared && size <= sparedAlong {
					sizes = append(sizes, size)
				}
			}
		}
	}
	left, err := m.askSpared(ctx, nb, msg, until, sizes)
	if err == nil && left > 0 && left != own {
		_, err = m.askSpared(ctx, nb, msg, until, []int64{left}) // it has another size now
	}
	if ctx.Err() != nil {
		return
	}
	// By now it is here, or says itself why it was not stored. If not, it did not come.
	if msg, _ = m.store.GetMessage(ctx, msg.ID); msg != nil && slices.ContainsFunc(msg.Attachments, isAsked(a.RetryRef)) {
		m.log.Debug().Err(err).Str("network", nb.network).Msg("A file that waited did not come")
		if _, saveErr := m.store.ReplaceAttachment(ctx, msg.ID, a.RetryRef, nb.mx.later.missing(a, err)); saveErr != nil {
			m.log.Warn().Err(saveErr).Msg("Could not save that a file did not come")
		}
	}
	if errors.Is(err, errNotConnected) {
		return // nothing was asked
	}
	// Not as long as in an import: a person waits for the next one.
	sleep(ctx, min(pagePause, nb.conn.HistoryPause/10))
}

// askSpared asks for a page and puts the files of these sizes in their messages. When the file of msg was
// left where it is again, because it has another size now, left is that size.
func (m *Manager) askSpared(ctx context.Context, nb *netBridge, msg *model.Message, until int64, sizes []int64) (left int64, err error) {
	if err = nb.forgetSpared(ctx); err != nil {
		return 0, err
	}
	var all int64
	for _, size := range sizes {
		all += size
	}
	asking, cancel := context.WithTimeout(ctx, historyTimeout+time.Duration(all/sparedSpeed)*time.Second)
	defer cancel()
	p, err := m.pageWith(asking, nb, msg, until, sparedPage, func(size int64) bool { return slices.Contains(sizes, size) })
	if err != nil {
		return 0, err
	}
	err = errNotOnPage
	for _, sent := range p.messages {
		if sent.ConvertedMessage == nil {
			continue
		}
		for _, part := range sent.Parts {
			msgID := MessageIDFromEvent(nb.mx.GenerateDeterministicEventID(p.portal.MXID, p.portal.PortalKey, sent.ID, part.ID))
			if size := m.takeSpared(ctx, nb, msgID, part); msgID == msg.ID {
				left, err = size, nil
			}
		}
	}
	return left, err
}

// takeSpared puts a file that came in after all in its message. When it was left where it is again, this
// gives its size.
func (m *Manager) takeSpared(ctx context.Context, nb *netBridge, msgID string, part *bridgev2.ConvertedMessagePart) (left int64) {
	if part.Content == nil {
		return 0
	}
	msg, err := m.store.GetMessage(ctx, msgID)
	if err != nil {
		return 0
	}
	for _, a := range msg.Attachments {
		if !isSpared(a.RetryRef) {
			continue
		}
		got := nb.mx.attachments(ctx, part.Content, a.Kind)
		if len(got) != 1 {
			continue
		}
		next := got[0]
		if size, spared := parseSpared(next.RetryRef); spared {
			left = size
			continue
		}
		if next.ID == "" { // too large, or no room on the disk: it can be asked for again
			a.State = next.State
			next = a
		}
		if _, err = m.store.ReplaceAttachment(ctx, msgID, a.RetryRef, next); err != nil && !errors.Is(err, store.ErrNotFound) {
			m.log.Warn().Err(err).Str("network", nb.network).Msg("Could not save a file that was fetched later")
		}
	}
	return left
}

// forgetSpared makes the Telegram connector forget the addresses that stand for "not fetched". It
// remembers where it put a file, and would give the same address again.
func (nb *netBridge) forgetSpared(ctx context.Context) error {
	if nb.network != "telegram" {
		return nil
	}
	_, err := nb.db.Exec(ctx, `DELETE FROM telegram_file WHERE mxc >= $1 AND mxc < $2`,
		string(contentURI(sparedPrefix)), string(contentURI(strings.TrimSuffix(sparedPrefix, "-")+".")))
	return err
}
