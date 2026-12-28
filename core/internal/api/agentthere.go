package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// Agents work in the chats that the person sees. While the app follows another Atrium (follow.go)
// their calls go there too, and so does every look at a chat before a call: what the person is asked
// has to be about the chat that gets the message. The level, the questions to the person and the
// mark of an agent stay here, on the computer that the agent runs on.

// onlyHere is for what only works with the chats of this computer.
func onlyHere() error {
	return &apiError{http.StatusConflict, "elsewhere", "This only works with the chats of this computer, and Atrium shows those of another computer or " +
		"an always-on Atrium now. The user can change that in Atrium: Settings, Cloud and browser, Which chats this app shows"}
}

// opensThere says whether the app sends such a request to the followed Atrium.
func opensThere(pattern string) bool {
	return (remoteRoutes[pattern] || connectRoutes[pattern] || keyRoutes[pattern]) && !ownRoutes[pattern]
}

// shown names the Atrium whose chats are on the screen; empty is this computer.
func (s *Server) shown() string {
	if !s.following() {
		return ""
	}
	if s.Sync != nil {
		if f := s.Sync.Following(); f != nil {
			return f.ID
		}
	}
	return "elsewhere"
}

// record answers a request in memory. A connection that breaks halfway an answer is a failure, and
// not the end of whoever asked.
func record(h http.Handler, r *http.Request) (rec *recorder, err error) {
	rec = &recorder{}
	defer func() {
		if p := recover(); p != nil {
			if p != http.ErrAbortHandler {
				panic(p)
			}
			err = offline()
		}
	}()
	h.ServeHTTP(rec, r)
	return rec, nil
}

func offline() error {
	return &apiError{http.StatusServiceUnavailable, "offline", webaccess.ErrOffline.Error()}
}

// fromThere reads something of the followed Atrium.
func fromThere[T any](ctx context.Context, s *Server, path string) (out T, err error) {
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, path, nil)
	if err != nil {
		return out, badRequest("Invalid address")
	}
	rec, err := record(http.HandlerFunc(s.passOn), r)
	switch {
	case err != nil:
		return out, err
	case rec.status == http.StatusNotFound:
		return out, store.ErrNotFound
	case rec.status == http.StatusServiceUnavailable:
		return out, offline()
	}
	raw, err := rec.result()
	if err != nil {
		return out, badRequest(err.Error())
	}
	if len(raw) == 0 || json.Unmarshal(raw, &out) != nil {
		return out, offline()
	}
	return out, nil
}

// one reads one thing by its id. An answer about something else counts as none.
func one[T any](ctx context.Context, s *Server, path, id string, idOf func(*T) string) (*T, error) {
	out, err := fromThere[T](ctx, s, path+url.PathEscape(id))
	if err == nil && idOf(&out) != id {
		err = store.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// find reads a list and picks one thing out of it.
func find[T any](ctx context.Context, s *Server, path, id string, idOf func(*T) string) (*T, error) {
	all, err := fromThere[[]T](ctx, s, path)
	if err != nil {
		return nil, err
	}
	for i := range all {
		if idOf(&all[i]) == id {
			return &all[i], nil
		}
	}
	return nil, store.ErrNotFound
}

func (s *Server) shownChat(ctx context.Context, id string) (*model.Chat, error) {
	if s.following() {
		return one(ctx, s, "/v1/chats/", id, func(c *model.Chat) string { return c.ID })
	}
	return s.Store.GetChat(ctx, id)
}

func (s *Server) shownContact(ctx context.Context, id string) (*model.Contact, error) {
	if s.following() {
		return one(ctx, s, "/v1/contacts/", id, func(c *model.Contact) string { return c.ID })
	}
	return s.Store.GetContact(ctx, id)
}

func (s *Server) shownMessage(ctx context.Context, id string) (*model.Message, error) {
	if s.following() {
		return one(ctx, s, "/v1/messages/", id, func(m *model.Message) string { return m.ID })
	}
	return s.Store.GetMessage(ctx, id)
}

func (s *Server) shownScheduled(ctx context.Context, id string) (*model.Scheduled, error) {
	if s.following() {
		return find(ctx, s, "/v1/scheduled", id, func(m *model.Scheduled) string { return m.ID })
	}
	return s.Store.GetScheduled(ctx, id)
}

func (s *Server) shownAccount(ctx context.Context, id string) (*model.Account, error) {
	if s.following() {
		return find(ctx, s, "/v1/accounts", id, func(a *model.Account) string { return a.ID })
	}
	return s.Store.GetAccount(ctx, id)
}

func (s *Server) shownNetworks(ctx context.Context) ([]model.Network, error) {
	if s.following() {
		return fromThere[[]model.Network](ctx, s, "/v1/networks")
	}
	return s.Backend.Networks(), nil
}

// shownPeople are the members of a chat, or without one everybody the account knows.
func (s *Server) shownPeople(ctx context.Context, accountID string, chat *model.Chat) ([]model.Person, error) {
	switch there := s.following(); {
	case there && chat != nil:
		return fromThere[[]model.Person](ctx, s, "/v1/chats/"+url.PathEscape(chat.ID)+"/members")
	case there:
		return fromThere[[]model.Person](ctx, s, "/v1/accounts/"+url.PathEscape(accountID)+"/people")
	case chat != nil:
		return s.Backend.Members(ctx, chat)
	}
	return s.Backend.AccountPeople(ctx, accountID)
}

// shownFile gives the name of a file that an agent wants to send: one it just gave to Atrium, which
// is on this computer, or one of a message.
func (s *Server) shownFile(ctx context.Context, id string) (store.MediaMeta, error) {
	meta, err := s.Store.GetMediaMeta(ctx, id)
	if err == nil {
		return meta, nil
	}
	if !s.following() {
		return store.MediaMeta{}, err
	}
	r, err := http.NewRequestWithContext(ctx, http.MethodGet, "/v1/media/"+url.PathEscape(id), nil)
	if err != nil {
		return store.MediaMeta{}, err
	}
	r.Header.Set("Range", "bytes=0-0") // only what it is called
	rec, err := record(http.HandlerFunc(s.passOn), r)
	if err != nil {
		return store.MediaMeta{}, err
	}
	if rec.status >= 300 {
		return store.MediaMeta{}, store.ErrNotFound
	}
	_, params, _ := mime.ParseMediaType(rec.Header().Get("Content-Disposition"))
	file := store.MediaMeta{ID: id, Name: params["filename"]}
	if _, size, ok := strings.Cut(rec.Header().Get("Content-Range"), "/"); ok {
		file.Size, _ = strconv.ParseInt(size, 10, 64)
	}
	return file, nil
}

// canConnectThere refuses to ask the person for something that the followed Atrium does not do:
// networks can only be connected and removed on an always-on one.
func (s *Server) canConnectThere(ctx context.Context) error {
	if !s.following() {
		return nil
	}
	health, err := fromThere[struct {
		AlwaysOn bool `json:"always_on"`
	}](ctx, s, "/v1/health")
	if err == nil && !health.AlwaysOn {
		err = onlyHere()
	}
	return err
}

// toThere is a call of an agent for the followed Atrium. A file that the agent gave to Atrium is on
// this computer, so it goes along with the message, as when the person picks one in the app.
func (s *Server) toThere(r *http.Request, call agentCall, body []byte) (*http.Request, func(), error) {
	nothing := func() {}
	if call.pattern != "POST /v1/chats/{id}/messages" {
		return r, nothing, nil
	}
	var in struct {
		outgoing
		Text     string `json:"text"`
		MediaID  string `json:"media_id"`
		Sticker  bool   `json:"sticker"`
		ViewOnce bool   `json:"view_once"`
	}
	if json.Unmarshal(body, &in) != nil || in.MediaID == "" {
		return r, nothing, nil
	}
	meta, err := s.Store.GetMediaMeta(r.Context(), in.MediaID)
	if errors.Is(err, store.ErrNotFound) {
		return r, nothing, nil // a file of a message there
	}
	if err != nil {
		return nil, nil, err
	}
	file, _, _, err := s.Media.Reader(in.MediaID)
	if err != nil {
		return r, nothing, nil
	}
	if in.Agent {
		in.Text = model.MarkAgent(in.Text)
	}
	mentions, err := json.Marshal(in.Mentions)
	if err != nil {
		_ = file.Close()
		return nil, nil, err
	}
	fields := map[string]string{"caption": in.Text, "reply_to": in.ReplyTo, "thread_root": in.ThreadRoot, "client_txn_id": in.ClientTxnID}
	if len(in.Mentions) > 0 {
		fields["mentions"] = string(mentions)
	}
	if in.Sticker {
		fields["sticker"] = "true"
	}
	if in.ViewOnce {
		fields["view_once"] = "true"
	}
	read, write := io.Pipe()
	form := multipart.NewWriter(write)
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer func() { _ = file.Close() }()
		_ = write.CloseWithError(writeForm(form, fields, meta, file))
	}()
	stop := func() {
		_ = read.Close()
		<-done
	}
	out, err := http.NewRequestWithContext(r.Context(), r.Method, r.URL.String(), read)
	if err != nil {
		stop()
		return nil, nil, err
	}
	out.ContentLength = -1
	out.Header.Set("Content-Type", form.FormDataContentType())
	return out, stop, nil
}

func writeForm(form *multipart.Writer, fields map[string]string, meta store.MediaMeta, file io.Reader) error {
	names := make([]string, 0, len(fields))
	for name := range fields {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		if fields[name] == "" {
			continue
		}
		if err := form.WriteField(name, fields[name]); err != nil {
			return err
		}
	}
	h := textproto.MIMEHeader{}
	h.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": "file", "filename": meta.Name}))
	h.Set("Content-Type", meta.Mime)
	part, err := form.CreatePart(h)
	if err != nil {
		return err
	}
	if _, err = io.Copy(part, file); err != nil {
		return err
	}
	return form.Close()
}

// agentTarget is where a call of an agent goes: this computer, or the Atrium whose chats are on the
// screen.
func (s *Server) agentTarget(api http.Handler, call agentCall, body []byte) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.following() || !opensThere(call.pattern) && !s.calendarOpensThere(r.Context(), call.pattern, r.URL.Path) {
			api.ServeHTTP(w, r)
			return
		}
		r, stop, err := s.toThere(r, call, body)
		if err != nil {
			s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
			return
		}
		defer stop()
		if calendarRoutes[call.pattern] {
			s.passCalendarOn(w, r, call.pattern, body)
			return
		}
		s.passOn(w, r)
	})
}
