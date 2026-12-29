package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	gosync "sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// Hands-free is about the chats that the app shows: those of the Atrium that this computer follows
// (follow.go), such as the one in the cloud, and with "here" also those of the networks that are only
// connected on this computer. An account that is on both counts as one of the followed Atrium, as in
// api/both.ts of the app.

const (
	// thereWait is how long a sentence waits for the followed Atrium.
	thereWait = 45 * time.Second
	// thereAccountsFor is how long the list of its accounts is good for.
	thereAccountsFor = 15 * time.Second
	// maxFileThere is the largest file that goes along to an agent from there.
	maxFileThere = 64 << 20
	pagesThere   = 25
)

// shownChats reads what the app shows, for hands-free.
type shownChats struct {
	s *Server

	mu       gosync.Mutex
	of       string // the Atrium that accounts are of
	accounts map[string]bool
	at       time.Time
}

// here says whether the app shows chats of this computer beside those of the followed Atrium.
func (c *shownChats) here() bool {
	if c.s.Sync == nil {
		return false
	}
	f := c.s.Sync.Following()
	return f != nil && f.Here
}

// there gives the accounts of the followed Atrium.
func (c *shownChats) there(ctx context.Context) (map[string]bool, error) {
	of := c.s.shown()
	c.mu.Lock()
	known, fresh := c.accounts, c.of == of && time.Since(c.at) < thereAccountsFor
	c.mu.Unlock()
	if fresh {
		return known, nil
	}
	list, err := fromThere[[]model.Account](ctx, c.s, "/v1/accounts")
	if err != nil {
		return nil, err
	}
	out := map[string]bool{}
	for _, a := range list {
		out[a.ID] = true
	}
	c.mu.Lock()
	c.of, c.accounts, c.at = of, out, time.Now()
	c.mu.Unlock()
	return out, nil
}

// ownChat gives a chat of this computer that the app shows, or nil when it has to come from there.
func (c *shownChats) ownChat(ctx context.Context, id string) (*model.Chat, error) {
	if c.s.following() && !c.here() {
		return nil, nil
	}
	chat, err := c.s.Store.GetChat(ctx, id)
	if !c.s.following() {
		return chat, err
	}
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	there, err := c.there(ctx)
	if err != nil || there[chat.AccountID] {
		return nil, err
	}
	return chat, nil
}

// ownMessage is ownChat for a message.
func (c *shownChats) ownMessage(ctx context.Context, id string) (*model.Message, error) {
	if c.s.following() && !c.here() {
		return nil, nil
	}
	m, err := c.s.Store.GetMessage(ctx, id)
	if !c.s.following() {
		return m, err
	}
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if chat, err := c.ownChat(ctx, m.ChatID); err != nil || chat == nil {
		return nil, err
	}
	return m, nil
}

func (c *shownChats) ListChats(ctx context.Context, f store.ChatFilter) ([]*model.Chat, string, error) {
	if !c.s.following() {
		return c.s.Store.ListChats(ctx, f)
	}
	ctx, cancel := context.WithTimeout(ctx, thereWait)
	defer cancel()
	var out []*model.Chat
	cursor := ""
	for range pagesThere {
		q := url.Values{"filter": {f.Filter}, "limit": {strconv.Itoa(f.Limit)}}
		if cursor != "" {
			q.Set("cursor", cursor)
		}
		page, err := fromThere[struct {
			Chats []*model.Chat `json:"chats"`
			Next  string        `json:"next_cursor"`
		}](ctx, c.s, "/v1/chats?"+q.Encode())
		if err != nil {
			return nil, "", err
		}
		out = append(out, page.Chats...)
		if cursor = page.Next; cursor == "" {
			break
		}
	}
	if !c.here() {
		return out, "", nil
	}
	there, err := c.there(ctx)
	if err != nil {
		return nil, "", err
	}
	for f.Cursor = ""; ; {
		page, next, err := c.s.Store.ListChats(ctx, f)
		if err != nil {
			return nil, "", err
		}
		for _, chat := range page {
			if !there[chat.AccountID] {
				out = append(out, chat)
			}
		}
		if f.Cursor = next; next == "" {
			return out, "", nil
		}
	}
}

func (c *shownChats) GetChat(ctx context.Context, id string) (*model.Chat, error) {
	if chat, err := c.ownChat(ctx, id); err != nil || chat != nil {
		return chat, err
	}
	return c.s.shownChat(ctx, id)
}

func (c *shownChats) GetMessage(ctx context.Context, id string) (*model.Message, error) {
	if m, err := c.ownMessage(ctx, id); err != nil || m != nil {
		return m, err
	}
	return c.s.shownMessage(ctx, id)
}

// ListMessages is about one chat at a time in hands-free.
func (c *shownChats) ListMessages(ctx context.Context, ids []string, before int64, limit int) ([]*model.Message, bool, error) {
	if len(ids) == 0 {
		return nil, false, nil
	}
	if chat, err := c.ownChat(ctx, ids[0]); err != nil {
		return nil, false, err
	} else if chat != nil {
		return c.s.Store.ListMessages(ctx, ids, before, limit)
	}
	q := url.Values{"chat_ids": {strings.Join(ids, ",")}, "limit": {strconv.Itoa(limit)}}
	if before > 0 {
		q.Set("before", strconv.FormatInt(before, 10))
	}
	page, err := fromThere[store.MessageWindow](ctx, c.s, "/v1/messages?"+q.Encode())
	return page.Messages, page.HasMore, err
}

// ListLabels gives those of the followed Atrium: sync keeps them the same on both.
func (c *shownChats) ListLabels(ctx context.Context) ([]*model.Label, error) {
	if !c.s.following() {
		return c.s.Store.ListLabels(ctx)
	}
	return fromThere[[]*model.Label](ctx, c.s, "/v1/labels")
}

func (c *shownChats) ListReminders(ctx context.Context) ([]*model.Reminder, error) {
	return ofBoth(ctx, c, "/v1/reminders", c.s.Store.ListReminders, func(r *model.Reminder) (string, string, int64) { return r.ID, r.ChatID, r.At })
}

func (c *shownChats) ListScheduled(ctx context.Context) ([]*model.Scheduled, error) {
	return ofBoth(ctx, c, "/v1/scheduled", c.s.Store.ListScheduled, func(m *model.Scheduled) (string, string, int64) { return m.ID, m.ChatID, m.SendAt })
}

// ofBoth reads a list that is on both, in the order of time. Of this computer it takes what is about a
// chat that only this one has.
func ofBoth[T any](ctx context.Context, c *shownChats, path string, own func(context.Context) ([]*T, error), of func(*T) (id, chat string, at int64)) ([]*T, error) {
	if !c.s.following() {
		return own(ctx)
	}
	out, err := fromThere[[]*T](ctx, c.s, path)
	if err != nil || !c.here() {
		return out, err
	}
	seen := map[string]bool{}
	for _, v := range out {
		id, _, _ := of(v)
		seen[id] = true
	}
	mine, err := own(ctx)
	if err != nil {
		return nil, err
	}
	for _, v := range mine {
		id, chatID, _ := of(v)
		if seen[id] {
			continue
		}
		if chat, err := c.ownChat(ctx, chatID); err != nil {
			return nil, err
		} else if chat != nil {
			out = append(out, v)
		}
	}
	slices.SortStableFunc(out, func(a, b *T) int {
		_, _, x := of(a)
		_, _, y := of(b)
		return cmp.Compare(x, y)
	})
	return out, nil
}

// do is a call of hands-free, to the Atrium that has the chat it is about.
func (c *shownChats) do(ctx context.Context, mux http.Handler, method, path string, body, out any) error {
	if !c.s.following() {
		return doIn(ctx, mux, method, path, body, out)
	}
	bare, _, _ := strings.Cut(path, "?")
	part := strings.Split(strings.TrimPrefix(bare, "/v1/"), "/")
	id := ""
	if len(part) > 1 {
		id, _ = url.PathUnescape(part[1])
	}
	var mine bool
	var err error
	switch part[0] {
	case "chats":
		mine, err = c.isOwn(ctx, id)
	case "messages":
		var m *model.Message
		m, err = c.ownMessage(ctx, id)
		mine = m != nil
		if err == nil && len(part) == 3 && part[2] == "forward" {
			if done, err := c.carry(ctx, mux, id, mine, body, out); done {
				return err
			}
		}
	case "reminders":
		mine, err = c.ownReminder(ctx, id, body)
	case "scheduled":
		var m *model.Scheduled
		if m, err = c.s.Store.GetScheduled(ctx, id); err == nil {
			mine, err = c.isOwn(ctx, m.ChatID)
		} else if errors.Is(err, store.ErrNotFound) {
			err = nil
		}
	case "search":
		return c.search(ctx, mux, path, out)
	default: // mail is always on this computer
		mine = true
	}
	switch {
	case err != nil:
		return err
	case mine:
		return doIn(ctx, mux, method, path, body, out)
	}
	return c.doThere(ctx, method, path, body, out)
}

func (c *shownChats) isOwn(ctx context.Context, chatID string) (bool, error) {
	chat, err := c.ownChat(ctx, chatID)
	return chat != nil, err
}

func (c *shownChats) doThere(ctx context.Context, method, path string, body, out any) error {
	ctx, cancel := context.WithTimeout(ctx, thereWait)
	defer cancel()
	r, err := inside(ctx, method, path, body)
	if err != nil {
		return err
	}
	rec, err := record(http.HandlerFunc(c.s.passOn), r)
	if err != nil {
		return err
	}
	return inTo(rec.status, rec.body.Bytes(), out)
}

// ownReminder says whether a reminder is about a chat that only this computer has.
func (c *shownChats) ownReminder(ctx context.Context, id string, body any) (bool, error) {
	var in struct {
		ChatID string `json:"chat_id"`
	}
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return false, err
		}
		if err = json.Unmarshal(raw, &in); err != nil {
			return false, err
		}
		return c.isOwn(ctx, in.ChatID)
	}
	all, err := c.s.Store.ListReminders(ctx)
	if err != nil {
		return false, err
	}
	for _, r := range all {
		if r.ID == id {
			return c.isOwn(ctx, r.ChatID)
		}
	}
	return false, nil
}

// carry passes a message on to a chat of the other Atrium. That one does not have it, so it goes as a
// new message. It answers done when it was such a message.
func (c *shownChats) carry(ctx context.Context, mux http.Handler, id string, mine bool, body, out any) (done bool, err error) {
	var to struct {
		ChatID string `json:"chat_id"`
	}
	raw, err := json.Marshal(body)
	if err == nil {
		err = json.Unmarshal(raw, &to)
	}
	if err != nil {
		return true, err
	}
	target, err := c.isOwn(ctx, to.ChatID)
	if err != nil {
		return true, err
	}
	if target == mine {
		return false, nil
	}
	m, err := c.GetMessage(ctx, id)
	if err != nil {
		return true, err
	}
	if len(m.Attachments) > 0 || strings.TrimSpace(m.Text) == "" {
		return true, badRequest("By voice only text can go from the cloud to a network of this computer, or back. Forward this one in the app")
	}
	return true, c.do(ctx, mux, http.MethodPost, "/v1/chats/"+url.PathEscape(to.ChatID)+"/messages", map[string]any{"text": m.Text}, out)
}

// search looks on both, newest first.
func (c *shownChats) search(ctx context.Context, mux http.Handler, path string, out any) error {
	type found struct {
		Messages []*model.Message `json:"messages"`
	}
	var all, own found
	if err := c.doThere(ctx, http.MethodGet, path, nil, &all); err != nil {
		return err
	}
	if c.here() {
		if err := doIn(ctx, mux, http.MethodGet, path, nil, &own); err != nil {
			return err
		}
		for _, m := range own.Messages {
			mine, err := c.isOwn(ctx, m.ChatID)
			if err != nil {
				return err
			}
			if mine {
				all.Messages = append(all.Messages, m)
			}
		}
		slices.SortStableFunc(all.Messages, func(a, b *model.Message) int { return cmp.Compare(b.Timestamp, a.Timestamp) })
	}
	raw, err := json.Marshal(all)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// file reads a file of a message there, for an agent on this computer.
func (c *shownChats) file(ctx context.Context, a model.Attachment) ([]byte, error) {
	if !c.s.following() || a.Size > maxFileThere {
		return nil, store.ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, thereWait)
	defer cancel()
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, "/v1/media/"+url.PathEscape(a.ID), nil)
	if err != nil {
		return nil, err
	}
	rec, err := record(http.HandlerFunc(c.s.passOn), r)
	if err != nil {
		return nil, err
	}
	if rec.status != http.StatusOK {
		return nil, store.ErrNotFound
	}
	return rec.body.Bytes(), nil
}

// newsFromThere lets hands-free say what comes in at the followed Atrium.
func (s *Server) newsFromThere(e webaccess.Event) {
	if s.Handsfree == nil {
		return
	}
	var data any
	switch e.Type {
	case "message.upserted":
		data = &model.Message{}
	case "reminder.fired":
		data = &model.Reminder{}
	default:
		return
	}
	if json.Unmarshal(e.Data, data) == nil {
		s.Handsfree.News(events.Event{Type: e.Type, Data: data})
	}
}

// cloudReach is what hands-free in the cloud works with: there is no window, but the key is there. Without
// a key the browser that talks can ask a computer (voicehelp.go).
func (s *Server) cloudReach(h *handsfree.Service, mux http.Handler) handsfree.Reach {
	return handsfree.Reach{
		Do: func(ctx context.Context, method, path string, body, out any) error {
			return doIn(ctx, mux, method, path, body, out)
		},
		AI: func(ctx context.Context, instruction, text string) (string, error) {
			if text, asked, err := s.askVoiceHelper(ctx, "ai", map[string]string{"instruction": instruction, "text": text}); asked || err != nil {
				return text, err
			}
			var out said
			err := doIn(ctx, mux, http.MethodPost, "/v1/ai/chat", map[string]any{"model": h.AIModels().AIModel, "messages": []map[string]string{
				{"role": "system", "content": instruction}, {"role": "user", "content": text},
			}}, &out)
			return out.Text, err
		},
		Transcribe: func(ctx context.Context, mediaID string) (string, error) {
			if text, asked, err := s.askVoiceHelper(ctx, "transcribe", map[string]string{"media_id": mediaID}); asked || err != nil {
				return text, err
			}
			var out said
			err := doIn(ctx, mux, http.MethodPost, "/v1/ai/transcribe", map[string]string{"model": h.AIModels().TranscribeModel, "media_id": mediaID}, &out)
			return out.Text, err
		},
		Mail: s.sendLetter,
	}
}
