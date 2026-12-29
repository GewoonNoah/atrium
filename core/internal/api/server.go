// Package api serves Atrium's local HTTP and WebSocket API (docs/api.md).
package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/beeper"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/push"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/triggers"
	"github.com/IAMichan/atrium/core/internal/vault"
	"github.com/IAMichan/atrium/core/internal/version"
	"github.com/IAMichan/atrium/core/internal/webhost"
)

// AppOrigin is the origin of the packaged desktop app.
const AppOrigin = "atrium://app"

const maxJSONBody = 1 << 20

// maxLogoBody is for a body with a logo of at most 5 MB in base64.
const maxLogoBody = 8 << 20

// Backend performs actions that involve a network. It is implemented by the
// bridge manager and by the demo simulator.
type Backend interface {
	Networks() []model.Network

	StartLogin(ctx context.Context, network, flowID, accountID string) (*model.LoginStep, error)
	SubmitLogin(ctx context.Context, loginID string, sub model.LoginSubmit) (*model.LoginStep, error)
	WaitLogin(ctx context.Context, loginID, stepID string) (*model.LoginStep, error)
	CancelLogin(loginID string)

	Reconnect(ctx context.Context, accountID string) error
	Logout(ctx context.Context, accountID string) error

	// Spaces are places with many chats, such as Discord servers; the user picks which come in.
	Spaces(ctx context.Context, accountID string) ([]model.Space, error)
	SetSpace(ctx context.Context, accountID, spaceID string, on bool) error
	// LoadHistory imports one more batch of older messages and reports whether there may be more.
	LoadHistory(ctx context.Context, chat *model.Chat) (more bool, err error)
	// RefreshStatuses gets new stories on networks that do not send them by themselves.
	RefreshStatuses(ctx context.Context) error
	// TellSeen tells the networks that the user looked at updates, when others may know. It never fails.
	TellSeen(ctx context.Context, posts []store.StatusPost)
	// Mirror repeats a pin, mute or unread mark on the network. It never fails.
	Mirror(ctx context.Context, chat *model.Chat, p store.ChatPatch, unread *bool)

	SendText(ctx context.Context, chat *model.Chat, out model.Outgoing) (*model.Message, error)
	SendMedia(ctx context.Context, chat *model.Chat, up model.Upload, out model.Outgoing) (*model.Message, error)
	SendContacts(ctx context.Context, chat *model.Chat, cards []model.ContactCard, out model.Outgoing) (*model.Message, error)
	SendLocation(ctx context.Context, chat *model.Chat, loc model.Location, out model.Outgoing) (*model.Message, error)
	SendPoll(ctx context.Context, chat *model.Chat, poll model.Poll, out model.Outgoing) (*model.Message, error)
	Vote(ctx context.Context, chat *model.Chat, msg *model.Message, answers []string) error
	// PressButton tells a bot which of the buttons under its message was pressed.
	PressButton(ctx context.Context, chat *model.Chat, msg *model.Message, buttonID string) error
	// AcceptInvite joins the group that a message is an invitation to.
	AcceptInvite(ctx context.Context, chat *model.Chat, msg *model.Message) error
	RefreshPoll(ctx context.Context, chat *model.Chat, msg *model.Message) error
	Edit(ctx context.Context, chat *model.Chat, msg *model.Message, text string) error
	Delete(ctx context.Context, chat *model.Chat, msg *model.Message) error
	React(ctx context.Context, chat *model.Chat, msg *model.Message, key string) error
	Unreact(ctx context.Context, chat *model.Chat, msg *model.Message, key string) error
	MarkRead(ctx context.Context, chat *model.Chat) error
	Typing(ctx context.Context, chat *model.Chat, typing bool) error
	// Viewing tells which chat is open, for networks that only then say who is typing.
	Viewing(ctx context.Context, chat *model.Chat, viewing bool) error

	Members(ctx context.Context, chat *model.Chat) ([]model.Person, error)
	AccountPeople(ctx context.Context, accountID string) ([]model.Person, error)
	FindPerson(ctx context.Context, accountID, identifier string) (*model.Person, error)
	SearchPeople(ctx context.Context, accountID, query string) ([]model.Person, error)
	StartChat(ctx context.Context, accountID, personID string) (*model.Chat, error)

	GroupSpecs(ctx context.Context, accountID string) ([]model.GroupSpec, error)
	CreateGroup(ctx context.Context, accountID, groupType, name string, people []string) (*model.Chat, error)
	RenameChat(ctx context.Context, chat *model.Chat, name string) error
	// SetTopic changes the description of a group; an empty one removes it.
	SetTopic(ctx context.Context, chat *model.Chat, topic string) error
	// SetAdmin makes a member admin, or an ordinary member again.
	SetAdmin(ctx context.Context, chat *model.Chat, personID string, admin bool) error
	// InviteLink is the link to join a group. A reset makes a new one, and the old one stops working.
	InviteLink(ctx context.Context, chat *model.Chat, reset bool) (string, error)
	// JoinRequests lists who waits to be let into a group.
	JoinRequests(ctx context.Context, chat *model.Chat) ([]model.Person, error)
	AnswerJoinRequest(ctx context.Context, chat *model.Chat, personID string, accept bool) error
	// MakeMeeting makes an online meeting and gives the link to join it.
	MakeMeeting(ctx context.Context, accountID, subject string) (string, error)
	// LookAtInvite tells what a link leads to, without joining.
	LookAtInvite(ctx context.Context, accountID, link string) (*model.Invite, error)
	// Join joins the group or channel of a link.
	Join(ctx context.Context, accountID, link string) error
	// StickerPacks lists the packs of an account, without their stickers.
	StickerPacks(ctx context.Context, accountID string) ([]model.StickerPack, error)
	// OpenStickerPack gets the stickers of a pack. With add it also stays in the list.
	OpenStickerPack(ctx context.Context, accountID, url string, add bool) (*model.StickerPack, error)
	ForgetStickerPack(ctx context.Context, accountID, url string) error
	// WorkStatus is what colleagues see of an account.
	WorkStatus(ctx context.Context, accountID string) (*model.WorkStatus, error)
	SetWorkStatus(ctx context.Context, accountID string, p model.WorkStatusPatch) error
	// SetChatAvatar sets the group photo to a stored image, or removes it when mediaID is empty.
	SetChatAvatar(ctx context.Context, chat *model.Chat, mediaID string) error
	Invite(ctx context.Context, chat *model.Chat, personID string) error
	RemoveMember(ctx context.Context, chat *model.Chat, personID string) error
	Leave(ctx context.Context, chat *model.Chat) error
	AcceptRequest(ctx context.Context, chat *model.Chat) error
	BlockUser(ctx context.Context, chat *model.Chat, block, report bool) error
	SetDisappearing(ctx context.Context, chat *model.Chat, seconds int64) error
	// DeleteChat deletes a chat, with both also for the other person.
	DeleteChat(ctx context.Context, chat *model.Chat, both bool) error
	// RemoveChat removes a chat only here; the network keeps it.
	RemoveChat(ctx context.Context, chat *model.Chat) error

	// Calls has the calls that ring or are going on.
	Calls() *calls.Book
	// StartCall calls the person of a direct chat; client is the app that has the sound.
	StartCall(ctx context.Context, chat *model.Chat, video bool, client string) (*model.Call, error)
}

// Scheduler sends messages later.
type Scheduler interface {
	Wake()
	SendNow(ctx context.Context, m *model.Scheduled) (*model.Message, error)
}

// Options configures a Server.
type Options struct {
	Log   zerolog.Logger
	Store *store.Store
	Media *media.Store
	// Vault has the key of kept messages, for a backup; nil when not available.
	Vault     *vault.Vault
	Hub       *events.Hub
	Backend   Backend
	Scheduler Scheduler
	// WebHost carries requests to the web clients that the desktop app runs; nil when there are none.
	WebHost *webhost.Host
	// Sync is the optional account and sync engine; nil when not available.
	Sync *sync.Engine
	// Agent is the switch for AI agents; nil when not available.
	Agent *agent.Access
	// Handsfree is the voice control; nil when not available.
	Handsfree *handsfree.Service
	// Push sends notifications to browsers; nil when not available.
	Push *push.Service
	// Triggers start agents on this computer for messages of other agents; nil when not available.
	Triggers *triggers.Service
	// Mail is the part for mailboxes; nil when not available.
	Mail *mail.Service
	// Calendar is the part for calendars; nil when not available.
	Calendar       *calendar.Service
	Token          string
	AllowedOrigins []string
	Demo           bool
	// AlwaysOn is an Atrium on a server (atriumd serve): what may only be done at a computer can
	// be done from elsewhere there, because nobody sits in front of it.
	AlwaysOn bool
	// Source is the other Atrium this computer can follow; nil when not available.
	Source Source
	// SourcePace makes KeepSource faster in tests; 0 is the normal pace.
	SourcePace time.Duration
	// Move takes accounts from this computer to an always-on Atrium; nil when not available.
	Move *move.Sender
	// MoveIn takes them in, on an always-on Atrium.
	MoveIn *move.Receiver
	// DataDir is the folder that backups are made of; empty turns them off.
	DataDir string
}

// Server is the local API.
type Server struct {
	Options
	started time.Time
	tickets ticketBox

	agentRequests *agent.Requests
	appCalls      appCallbox
	voiceCalls    appCallbox
	beeper        *beeper.Importer
	mailSent      sendLimit
	webPlaces     webPlaces
	outside       outside
	calendarPlace calendarPlace
	sourceGone    atomic.Bool // the followed Atrium did not answer since KeepCloud looked
}

// New creates a Server; an empty token is refused so the API can never be
// served without authentication.
func New(o Options) (*Server, error) {
	if len(o.Token) < 16 {
		return nil, errors.New("api: token is too short")
	}
	o.AllowedOrigins = append([]string{AppOrigin}, o.AllowedOrigins...)
	s := &Server{Options: o, started: time.Now(), beeper: beeper.New(), outside: theInternet()}
	s.agentRequests = agent.NewRequests(func(r agent.Request) { o.Hub.Publish("agent.request", r) })
	return s, nil
}

type handlerFunc func(w http.ResponseWriter, r *http.Request) (any, error)

// Handler returns the full HTTP handler including authentication.
func (s *Server) Handler() http.Handler {
	mux := s.routes()
	return s.guard(s.followed(mux), s.agentHandler(mux))
}

func (s *Server) routes() *http.ServeMux {
	mux := http.NewServeMux()
	route := func(pattern string, fn handlerFunc) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) { s.respond(w, r, fn) })
	}
	route("GET /v1/health", s.health)
	s.webRoutes(route)
	route("POST /v1/stream/ticket", s.streamTicket)
	route("GET /v1/networks", s.listNetworks)
	route("GET /v1/accounts", s.listAccounts)
	route("POST /v1/accounts/{id}/reconnect", s.reconnect)
	route("PATCH /v1/accounts/{id}", s.patchAccount)
	route("DELETE /v1/accounts/{id}", s.deleteAccount)
	route("GET /v1/accounts/{id}/people", s.accountPeople)
	route("POST /v1/accounts/{id}/people/find", s.findPerson)
	route("GET /v1/accounts/{id}/people/search", s.searchPeople)
	route("GET /v1/accounts/{id}/spaces", s.spaces)
	route("PUT /v1/accounts/{id}/spaces/{space}", s.setSpace)
	route("GET /v1/accounts/{id}/coder", s.coderChoices)
	route("POST /v1/accounts/{id}/coder", s.startCoder)
	route("POST /v1/accounts/{id}/chats", s.startChat)
	route("POST /v1/logins", s.startLogin)
	route("POST /v1/logins/{id}/submit", s.submitLogin)
	route("POST /v1/logins/{id}/wait", s.waitLogin)
	route("DELETE /v1/logins/{id}", s.cancelLogin)
	route("GET /v1/chats", s.listChats)
	route("GET /v1/chats/{id}", s.getChat)
	route("PATCH /v1/chats/{id}", s.patchChat)
	route("PATCH /v1/chats", s.patchChats)
	route("POST /v1/chats/{id}/read", s.markRead)
	route("POST /v1/chats/{id}/unread", s.markUnread)
	route("POST /v1/chats/{id}/typing", s.typing)
	route("POST /v1/chats/{id}/prepare", s.prepare)
	route("POST /v1/chats/{id}/viewing", s.viewing)
	route("POST /v1/chats/{id}/history", s.loadHistory)
	route("GET /v1/history", s.historyImport)
	route("POST /v1/history", s.setHistoryImport)
	route("GET /v1/style", s.writingStyle)
	route("PUT /v1/style", s.setWritingStyle)
	route("POST /v1/style/check", s.checkWriting)
	route("GET /v1/stats/chats", s.chatStats)
	route("GET /v1/stats/years/{year}", s.yearStats)
	route("GET /v1/stats/years/{year}/story", s.yearStory)
	route("POST /v1/chats/{id}/messages", s.sendMessage)
	route("GET /v1/chats/{id}/members", s.members)
	route("POST /v1/chats/{id}/members", s.addMember)
	route("DELETE /v1/chats/{id}/members/{person}", s.removeMember)
	route("DELETE /v1/chats/{id}", s.deleteChat)
	route("POST /v1/chats/{id}/remove", s.removeChat)
	route("POST /v1/chats/{id}/rename", s.renameGroup)
	route("PUT /v1/chats/{id}/topic", s.setTopic)
	route("PUT /v1/chats/{id}/members/{person}/admin", s.setAdmin)
	route("POST /v1/chats/{id}/invite-link", s.inviteLink)
	route("GET /v1/chats/{id}/join-requests", s.joinRequests)
	route("PUT /v1/chats/{id}/join-requests/{person}", s.answerJoinRequest)
	route("POST /v1/accounts/{id}/meetings", s.makeMeeting)
	route("POST /v1/accounts/{id}/invites", s.lookAtInvite)
	route("POST /v1/accounts/{id}/join", s.join)
	route("GET /v1/accounts/{id}/sticker-packs", s.stickerPacks)
	route("POST /v1/accounts/{id}/sticker-packs", s.openStickerPack)
	route("DELETE /v1/accounts/{id}/sticker-packs", s.forgetStickerPack)
	route("GET /v1/accounts/{id}/status", s.workStatus)
	route("PUT /v1/accounts/{id}/status", s.setWorkStatus)
	route("PUT /v1/chats/{id}/avatar", s.setAvatar)
	route("DELETE /v1/chats/{id}/avatar", s.removeAvatar)
	route("POST /v1/chats/{id}/leave", s.leave)
	route("POST /v1/chats/{id}/accept", s.acceptRequest)
	route("POST /v1/chats/{id}/block", s.block)
	route("POST /v1/chats/{id}/disappearing", s.disappearing)
	route("POST /v1/chats/{id}/polls", s.sendPoll)
	route("POST /v1/chats/{id}/location", s.sendLocation)
	route("GET /v1/places", s.findPlaces)
	route("POST /v1/chats/{id}/contacts", s.sendContacts)
	route("GET /v1/chats/{id}/receipts", s.receipts)
	route("GET /v1/t3code", s.getT3)
	route("POST /v1/t3code/pair", s.pairT3)
	route("GET /v1/chats/{id}/typed", s.typed)
	route("GET /v1/chats/{id}/coder", s.coder)
	route("POST /v1/chats/{id}/coder", s.actCoder)
	route("PUT /v1/chats/{id}/labels", s.setChatLabels)
	mux.HandleFunc("GET /v1/chats/{id}/export", s.export)
	route("POST /v1/chats/{id}/scheduled", s.schedule)
	route("GET /v1/scheduled", s.listScheduled)
	route("PATCH /v1/scheduled/{id}", s.patchScheduled)
	route("DELETE /v1/scheduled/{id}", s.deleteScheduled)
	route("POST /v1/scheduled/{id}/send", s.sendScheduled)
	route("GET /v1/messages", s.listMessages)
	route("GET /v1/messages/{id}", s.getMessage)
	route("PATCH /v1/messages/{id}", s.editMessage)
	route("GET /v1/messages/{id}/thread", s.thread)
	route("GET /v1/messages/{id}/edits", s.edits)
	route("GET /v1/messages/{id}/deleted", s.deletedMessage)
	route("DELETE /v1/messages/{id}/deleted", s.forgetDeleted)
	route("GET /v1/messages/{id}/reads", s.reads)
	route("GET /v1/messages/{id}/deliveries", s.deliveries)
	route("POST /v1/messages/{id}/vote", s.vote)
	route("POST /v1/messages/{id}/press", s.press)
	route("POST /v1/messages/{id}/join", s.acceptInvite)
	route("POST /v1/messages/{id}/refresh", s.refreshPoll)
	route("POST /v1/messages/{id}/retry", s.retry)
	route("POST /v1/messages/{id}/retry-media", s.retryMedia)
	route("PUT /v1/messages/{id}/transcripts/{media}", s.setTranscript)
	route("POST /v1/messages/{id}/forward", s.forward)
	route("PUT /v1/messages/{id}/bookmark", s.bookmark)
	route("DELETE /v1/messages/{id}/bookmark", s.bookmark)
	route("GET /v1/bookmarks", s.bookmarks)
	route("POST /v1/statuses/refresh", s.refreshStatuses)
	route("GET /v1/statuses/seen", s.statusSeen)
	route("POST /v1/statuses/seen", s.seeStatuses)
	route("DELETE /v1/messages/{id}", s.deleteMessage)
	route("POST /v1/messages/{id}/reactions", s.react)
	route("DELETE /v1/messages/{id}/reactions/{key}", s.unreact)
	route("GET /v1/contacts", s.listContacts)
	route("GET /v1/contacts/{id}", s.getContact)
	route("POST /v1/contacts/merge", s.mergeContacts)
	route("POST /v1/contacts/{id}/unmerge", s.unmergeContact)
	route("PUT /v1/contacts/{id}/photo", s.chooseContactPhoto)
	route("GET /v1/contacts/suggestions", s.suggestions)
	route("POST /v1/contacts/suggestions/{id}/dismiss", s.dismissSuggestion)
	route("PATCH /v1/contacts/{id}", s.renameContact)
	route("GET /v1/search", s.search)
	route("GET /v1/labels", s.listLabels)
	route("PUT /v1/labels/{id}", s.putLabel)
	route("DELETE /v1/labels/{id}", s.deleteLabel)
	route("GET /v1/rules", s.listRules)
	route("POST /v1/rules", s.saveRule)
	route("DELETE /v1/rules/{id}", s.deleteRule)
	route("POST /v1/rules/order", s.orderRules)
	route("POST /v1/rules/try", s.tryRule)
	route("GET /v1/rules/log", s.ruleLog)
	route("POST /v1/rules/log/{n}/undo", s.undoRule)
	route("GET /v1/alert-words", s.alertWords)
	route("PUT /v1/alert-words", s.setAlertWords)
	route("GET /v1/shared", s.shared)
	route("GET /v1/reminders", s.listReminders)
	route("PUT /v1/reminders/{id}", s.putReminder)
	route("DELETE /v1/reminders/{id}", s.deleteReminder)
	route("GET /v1/accounts/{id}/groups", s.groupSpecs)
	route("POST /v1/accounts/{id}/groups", s.createGroup)
	route("GET /v1/keep", s.keeping)
	route("PUT /v1/keep", s.setKeeping)
	route("GET /v1/typed", s.typedSettings)
	route("PUT /v1/typed", s.setTypedSettings)
	route("POST /v1/here", s.here)
	route("GET /v1/storage", s.storage)
	route("POST /v1/storage/clean", s.cleanStorage)
	mux.HandleFunc("POST /v1/backup", s.makeBackup)
	route("POST /v1/restore", s.restoreBackup)
	route("DELETE /v1/restore", s.dropRestore)
	s.callRoutes(route, mux)
	s.syncRoutes(route)
	s.moveRoutes(route)
	s.webHostRoutes(route)
	s.agentRoutes(mux, route)
	s.importRoutes(route)
	s.handsfreeRoutes(mux, route)
	s.triggerRoutes(route)
	s.mailRoutes(mux, route)
	s.calendarRoutes(route)
	s.pushRoutes(route)
	s.keyRoutes(route)
	mux.HandleFunc("GET /v1/media/{id}", s.serveMedia)
	route("PUT /v1/media/{id}/poster", s.putPoster)
	mux.HandleFunc("GET /v1/stream", s.stream)
	return mux
}

// guard enforces the three access rules: loopback Host (against DNS
// rebinding), a known Origin when there is one, and the bearer token.
func (s *Server) guard(api, agents http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		if host != "127.0.0.1" && host != "localhost" && host != "::1" && host != "[::1]" {
			writeError(w, http.StatusForbidden, "forbidden", "Unexpected Host header")
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" {
			if !slices.Contains(s.AllowedOrigins, origin) {
				writeError(w, http.StatusForbidden, "forbidden_origin", "This origin may not use the Atrium API")
				return
			}
			h := w.Header()
			h.Set("Access-Control-Allow-Origin", origin)
			h.Add("Vary", "Origin")
			h.Set("Access-Control-Expose-Headers", "Content-Range") // the size of a file that is read in pieces
			if r.Method == http.MethodOptions {
				h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE")
				h.Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
				h.Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next := api
		if s.fromAgent(r) {
			next = agents
		} else if !s.authorized(r) {
			writeError(w, http.StatusUnauthorized, "unauthorized", "Missing or wrong token")
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

// fromAgent says whether the request carries the key for AI agents, which opens other routes.
func (s *Server) fromAgent(r *http.Request) bool {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	return ok && s.Agent != nil && s.Agent.Allows(token)
}

func (s *Server) authorized(r *http.Request) bool {
	if token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		return subtle.ConstantTimeCompare([]byte(token), []byte(s.Token)) == 1
	}
	// Browsers cannot set headers on <img> and WebSocket requests.
	if r.Method != http.MethodGet {
		return false
	}
	switch {
	case r.URL.Path == "/v1/stream":
		// A single-use ticket, never the API token itself.
		return s.tickets.take(r.URL.Query().Get("ticket"), time.Now())
	case strings.HasPrefix(r.URL.Path, "/v1/media/"), mailMediaPath.MatchString(r.URL.EscapedPath()):
		// Only the media token: the API token in a media URL is refused.
		return tokensEqual(r.URL.Query().Get("token"), MediaToken(s.Token))
	}
	return false
}

type apiError struct {
	status  int
	code    string
	message string
}

func (e *apiError) Error() string { return e.message }

func badRequest(msg string) error { return &apiError{http.StatusBadRequest, "bad_request", msg} }

func (s *Server) respond(w http.ResponseWriter, r *http.Request, fn handlerFunc) {
	out, err := fn(w, r)
	if err != nil {
		err = mailError(err)
		var ae *apiError
		switch {
		case errors.As(err, &ae):
			writeError(w, ae.status, ae.code, ae.message)
		case errors.Is(err, store.ErrNotFound):
			writeError(w, http.StatusNotFound, "not_found", "Not found")
		case errors.Is(err, store.ErrBusy):
			writeError(w, http.StatusConflict, "busy", "That is being sent right now")
		case errors.Is(err, context.Canceled):
			cancelled(w)
		default:
			s.Log.Warn().Err(err).Str("method", r.Method).Str("route", r.Pattern).Msg("Request failed")
			writeError(w, http.StatusUnprocessableEntity, "failed", sentence(err.Error()))
		}
		return
	}
	if out == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// sentence turns an error into text for people: Go errors start lower-case.
func sentence(msg string) string {
	r, size := utf8.DecodeRuneInString(msg)
	return string(unicode.ToUpper(r)) + msg[size:]
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code, msg string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": msg}})
}

// cancelled answers a request that was stopped. Mostly nobody waits for it any more, but without an
// answer net/http says 200 with nothing in it, and the app would take that for one. What cancelled it
// can be the connection, so that is not used again.
func cancelled(w http.ResponseWriter) {
	w.Header().Set("Connection", "close")
	writeError(w, http.StatusServiceUnavailable, "cancelled", "This was stopped before it was done. Try again")
}

func decode(w http.ResponseWriter, r *http.Request, v any) error {
	return decodeUpTo(w, r, v, maxJSONBody)
}

func decodeUpTo(w http.ResponseWriter, r *http.Request, v any, limit int64) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit)).Decode(v); err != nil {
		return badRequest("Invalid JSON body")
	}
	return nil
}

func (s *Server) health(_ http.ResponseWriter, r *http.Request) (any, error) {
	accs, err := s.Store.ListAccounts(r.Context())
	if err != nil {
		return nil, err
	}
	healthy := 0
	for _, a := range accs {
		if a.State == model.StateConnected || a.State == model.StateBackfilling {
			healthy++
		}
	}
	return map[string]any{
		"version":   version.Version,
		"uptime_ms": time.Since(s.started).Milliseconds(),
		"demo":      s.Demo,
		"always_on": s.AlwaysOn,
		"accounts":  map[string]int{"total": len(accs), "healthy": healthy},
	}, nil
}
