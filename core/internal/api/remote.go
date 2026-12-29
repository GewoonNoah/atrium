package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"
)

// remoteRoutes is what a browser may use that is signed in to the same Atrium account and
// connects through the sync server (internal/webaccess): reading, writing and organising
// chats. A route that is not here is closed, so a new one has to be added on purpose.
//
// Left out: connecting and removing networks and calendars (except on an always-on Atrium), AI agents, importing, backups, cleaning up
// files, and everything about the account itself. Somebody who gets into a browser that was
// left open must not be able to take the account or the computer over.
var remoteRoutes = map[string]bool{
	"GET /v1/health":                             true,
	"GET /v1/networks":                           true,
	"GET /v1/accounts":                           true,
	"POST /v1/accounts/{id}/reconnect":           true,
	"PATCH /v1/accounts/{id}":                    true,
	"GET /v1/accounts/{id}/people":               true,
	"POST /v1/accounts/{id}/people/find":         true,
	"GET /v1/accounts/{id}/people/search":        true,
	"GET /v1/accounts/{id}/spaces":               true,
	"PUT /v1/accounts/{id}/spaces/{space}":       true,
	"GET /v1/accounts/{id}/coder":                true,
	"POST /v1/accounts/{id}/coder":               true, // see mayStartAgents
	"POST /v1/accounts/{id}/chats":               true,
	"GET /v1/accounts/{id}/groups":               true,
	"POST /v1/accounts/{id}/groups":              true,
	"GET /v1/chats":                              true,
	"PATCH /v1/chats":                            true,
	"GET /v1/chats/{id}":                         true,
	"PATCH /v1/chats/{id}":                       true,
	"DELETE /v1/chats/{id}":                      true,
	"POST /v1/chats/{id}/remove":                 true,
	"POST /v1/chats/{id}/read":                   true,
	"POST /v1/chats/{id}/unread":                 true,
	"POST /v1/chats/{id}/typing":                 true,
	"POST /v1/chats/{id}/prepare":                true,
	"POST /v1/chats/{id}/viewing":                true,
	"POST /v1/chats/{id}/history":                true,
	"POST /v1/chats/{id}/messages":               true,
	"GET /v1/chats/{id}/members":                 true,
	"POST /v1/chats/{id}/members":                true,
	"DELETE /v1/chats/{id}/members/{person}":     true,
	"POST /v1/chats/{id}/rename":                 true,
	"PUT /v1/chats/{id}/topic":                   true,
	"PUT /v1/chats/{id}/members/{person}/admin":  true,
	"POST /v1/chats/{id}/invite-link":            true,
	"GET /v1/chats/{id}/join-requests":           true,
	"PUT /v1/chats/{id}/join-requests/{person}":  true,
	"POST /v1/accounts/{id}/meetings":            true,
	"POST /v1/accounts/{id}/invites":             true,
	"POST /v1/accounts/{id}/join":                true,
	"GET /v1/accounts/{id}/sticker-packs":        true,
	"POST /v1/accounts/{id}/sticker-packs":       true,
	"DELETE /v1/accounts/{id}/sticker-packs":     true,
	"GET /v1/accounts/{id}/status":               true,
	"PUT /v1/accounts/{id}/status":               true,
	"PUT /v1/chats/{id}/avatar":                  true,
	"DELETE /v1/chats/{id}/avatar":               true,
	"POST /v1/chats/{id}/leave":                  true,
	"POST /v1/chats/{id}/accept":                 true,
	"POST /v1/chats/{id}/block":                  true,
	"POST /v1/chats/{id}/disappearing":           true,
	"POST /v1/chats/{id}/polls":                  true,
	"POST /v1/chats/{id}/location":               true,
	"GET /v1/places":                             true,
	"POST /v1/chats/{id}/contacts":               true,
	"GET /v1/chats/{id}/receipts":                true,
	"GET /v1/chats/{id}/typed":                   true,
	"GET /v1/chats/{id}/coder":                   true,
	"POST /v1/chats/{id}/coder":                  true, // see maySteer
	"PUT /v1/chats/{id}/labels":                  true,
	"GET /v1/chats/{id}/export":                  true,
	"POST /v1/chats/{id}/scheduled":              true,
	"GET /v1/scheduled":                          true,
	"PATCH /v1/scheduled/{id}":                   true,
	"DELETE /v1/scheduled/{id}":                  true,
	"POST /v1/scheduled/{id}/send":               true,
	"POST /v1/chats/{id}/call":                   true,
	"GET /v1/calls":                              true,
	"GET /v1/calls/history":                      true,
	"PATCH /v1/calls/{id}":                       true,
	"POST /v1/calls/{id}/answer":                 true,
	"POST /v1/calls/{id}/hangup":                 true,
	"GET /v1/calls/{id}/media":                   true,
	"POST /v1/calls/{id}/media":                  true,
	"GET /v1/history":                            true,
	"POST /v1/history":                           true,
	"GET /v1/style":                              true,
	"PUT /v1/style":                              true,
	"POST /v1/style/check":                       true,
	"GET /v1/stats/chats":                        true,
	"GET /v1/stats/years/{year}":                 true,
	"GET /v1/stats/years/{year}/story":           true,
	"GET /v1/messages":                           true,
	"GET /v1/messages/{id}":                      true,
	"PATCH /v1/messages/{id}":                    true,
	"DELETE /v1/messages/{id}":                   true,
	"GET /v1/messages/{id}/thread":               true,
	"GET /v1/messages/{id}/edits":                true,
	"GET /v1/messages/{id}/deleted":              true,
	"DELETE /v1/messages/{id}/deleted":           true,
	"GET /v1/messages/{id}/reads":                true,
	"GET /v1/messages/{id}/deliveries":           true,
	"POST /v1/messages/{id}/vote":                true,
	"POST /v1/messages/{id}/press":               true,
	"POST /v1/messages/{id}/join":                true,
	"POST /v1/messages/{id}/refresh":             true,
	"POST /v1/messages/{id}/retry":               true,
	"POST /v1/messages/{id}/retry-media":         true,
	"PUT /v1/messages/{id}/transcripts/{media}":  true,
	"POST /v1/messages/{id}/forward":             true,
	"PUT /v1/messages/{id}/bookmark":             true,
	"DELETE /v1/messages/{id}/bookmark":          true,
	"POST /v1/messages/{id}/reactions":           true,
	"DELETE /v1/messages/{id}/reactions/{key}":   true,
	"GET /v1/bookmarks":                          true,
	"POST /v1/statuses/refresh":                  true,
	"GET /v1/statuses/seen":                      true,
	"POST /v1/statuses/seen":                     true,
	"GET /v1/contacts":                           true,
	"GET /v1/contacts/{id}":                      true,
	"PATCH /v1/contacts/{id}":                    true,
	"POST /v1/contacts/merge":                    true,
	"POST /v1/contacts/{id}/unmerge":             true,
	"PUT /v1/contacts/{id}/photo":                true,
	"GET /v1/contacts/suggestions":               true,
	"POST /v1/contacts/suggestions/{id}/dismiss": true,
	"GET /v1/search":                             true,
	"GET /v1/labels":                             true,
	"PUT /v1/labels/{id}":                        true,
	"DELETE /v1/labels/{id}":                     true,
	"GET /v1/rules":                              true,
	"POST /v1/rules":                             true,
	"DELETE /v1/rules/{id}":                      true,
	"POST /v1/rules/order":                       true,
	"POST /v1/rules/try":                         true,
	"GET /v1/rules/log":                          true,
	"POST /v1/rules/log/{n}/undo":                true,
	"GET /v1/alert-words":                        true,
	"PUT /v1/alert-words":                        true,
	"GET /v1/shared":                             true,
	"GET /v1/push":                               true,
	"PUT /v1/push/devices":                       true,
	"POST /v1/push/devices/find":                 true,
	"POST /v1/push/devices/remove":               true,
	"POST /v1/push/shown":                        true,
	"POST /v1/push/test":                         true,
	"GET /v1/reminders":                          true,
	"PUT /v1/reminders/{id}":                     true,
	"DELETE /v1/reminders/{id}":                  true,
	"GET /v1/keep":                               true,
	"GET /v1/typed":                              true,
	"POST /v1/here":                              true,
	"GET /v1/storage":                            true,
	"GET /v1/media/{id}":                         true,
	"PUT /v1/media/{id}/poster":                  true,
	"GET /v1/sync/status":                        true,
	"POST /v1/sync/now":                          true,
	"GET /v1/sync/chat-keys":                     true,
	"GET /v1/sync/settings":                      true,
	"PUT /v1/sync/settings":                      true,
	"GET /v1/sync/backgrounds":                   true,
	"GET /v1/sync/backgrounds/{id}":              true,
	"PUT /v1/sync/backgrounds/{id}":              true,
	"DELETE /v1/sync/backgrounds/{id}":           true,
}

// connectRoutes are open as well on an always-on Atrium. Connecting a network needs the phone or
// the password of the person on that network, so an open browser alone gives nothing new away.
var connectRoutes = map[string]bool{
	"POST /v1/logins":             true,
	"POST /v1/logins/{id}/submit": true,
	"POST /v1/logins/{id}/wait":   true,
	"DELETE /v1/logins/{id}":      true,
	"DELETE /v1/accounts/{id}":    true,
	"POST /v1/storage/clean":      true,
	"PUT /v1/keep":                true,
	"PUT /v1/typed":               true,
}

// moveInRoutes are open on an always-on Atrium for the computers of the account that move their
// accounts to it. They only add: a network that is connected there is never replaced, and nothing
// that is there can be read with them.
var moveInRoutes = map[string]bool{
	"GET /v1/move":                true,
	"POST /v1/move":               true,
	"PUT /v1/move/{id}/parts/{n}": true,
	"POST /v1/move/{id}/commit":   true,
	"DELETE /v1/move/{id}":        true,
	"POST /v1/move/files":         true,
	"PUT /v1/move/files/{id}":     true,
}

// webRoutes are only for a browser, not for the app on another computer, which has its own mail and
// its own keys.
var webRoutes = map[string]bool{
	"GET /v1/web":                true,
	"POST /v1/web/window/{call}": true,
	"POST /v1/web/mail/ask":      true, // only asks: the yes is in PUT /v1/sync/options, which stays closed
}

// calendarRoutes are open to a browser too. The app asks them elsewhere only when the calendars are on
// the always-on Atrium that it follows (calendarthere.go), and never at another computer. Closed stay
// connecting, removing and signing in, and the list of mailboxes.
var calendarRoutes = map[string]bool{
	"GET /v1/calendar":                          true,
	"GET /v1/calendar/events":                   true,
	"GET /v1/calendar/events/{id}":              true,
	"GET /v1/calendar/search":                   true,
	"POST /v1/calendar/refresh":                 true,
	"PATCH /v1/calendar/calendars/{id}":         true,
	"POST /v1/calendar/events":                  true,
	"PUT /v1/calendar/events/{id}":              true,
	"DELETE /v1/calendar/events/{id}":           true,
	"POST /v1/calendar/accounts/{id}/reconnect": true,
}

// calendarAccountRoutes are open as well on an always-on Atrium, as connectRoutes are: connecting
// needs a password or a sign-in of that calendar. No answer has a password in it. Signing in at Infaris
// and Microsoft stays closed, because their page comes back to a port on the computer of the person.
var calendarAccountRoutes = map[string]bool{
	"POST /v1/calendar/accounts":               true,
	"PUT /v1/calendar/accounts/{id}":           true, // a computer gives one away
	"PATCH /v1/calendar/accounts/{id}":         true,
	"DELETE /v1/calendar/accounts/{id}":        true,
	"GET /v1/calendar/accounts/{id}/mailboxes": true,
}

// mailRoutes are open as well once the person allowed mail in the browser on this computer. Closed
// stay adding, removing and signing in to mailboxes, and what the window reports about web mailboxes.
var mailRoutes = map[string]bool{
	"GET /v1/mail/mailboxes":                      true,
	"PATCH /v1/mail/mailboxes/{id}":               true, // not the password, see patchMailbox
	"POST /v1/mail/mailboxes/{id}/reconnect":      true,
	"POST /v1/mail/mailboxes/{id}/warm":           true,
	"GET /v1/mail/mailboxes/{id}/folders":         true,
	"POST /v1/mail/mailboxes/{id}/folders":        true,
	"GET /v1/mail/mailboxes/{id}/signature":       true,
	"PUT /v1/mail/mailboxes/{id}/signature":       true,
	"POST /v1/mail/mailboxes/{id}/signature/sent": true,
	"GET /v1/mail/mailboxes/{id}/signature/frame": true,
	"GET /v1/mail/messages":                       true,
	"GET /v1/mail/messages/{id}":                  true,
	"POST /v1/mail/messages/{id}/pictures":        true,
	"GET /v1/mail/messages/{id}/edit":             true,
	"GET /v1/mail/messages/{id}/frame":            true,
	"GET /v1/mail/messages/{id}/files/{part}":     true,
	"GET /v1/mail/messages/{id}/insight":          true,
	"GET /v1/mail/messages/{id}/conversation":     true,
	"GET /v1/mail/messages/{id}/invite":           true,
	"POST /v1/mail/messages/{id}/invite":          true,
	"GET /v1/mail/messages/{id}/unsubscribe":      true,
	"POST /v1/mail/messages/{id}/unsubscribe":     true,
	"POST /v1/mail/refresh":                       true,
	"POST /v1/mail/older":                         true,
	"POST /v1/mail/search":                        true,
	"GET /v1/mail/index":                          true,
	"POST /v1/mail/mark":                          true,
	"POST /v1/mail/move":                          true,
	"POST /v1/mail/send":                          true,
	"POST /v1/mail/drafts":                        true,
	"GET /v1/mail/overview":                       true,
	"GET /v1/mail/outbox":                         true,
	"POST /v1/mail/outbox":                        true,
	"GET /v1/mail/outbox/{id}":                    true,
	"PATCH /v1/mail/outbox/{id}":                  true,
	"DELETE /v1/mail/outbox/{id}":                 true,
	"POST /v1/mail/outbox/{id}/send":              true,
	"GET /v1/mail/snoozed":                        true,
	"POST /v1/mail/snooze":                        true,
	"GET /v1/mail/followups":                      true,
	"POST /v1/mail/followups":                     true,
	"PATCH /v1/mail/followups/{id}":               true,
	"DELETE /v1/mail/followups/{id}":              true,
	"GET /v1/mail/rules":                          true,
	"POST /v1/mail/rules":                         true,
	"PUT /v1/mail/rules/{id}":                     true,
	"DELETE /v1/mail/rules/{id}":                  true,
	"PUT /v1/mail/rules/order":                    true,
	"GET /v1/mail/rules/log":                      true,
	"POST /v1/mail/rules/try":                     true,
	"POST /v1/mail/rules/undo":                    true,
	"GET /v1/mail/newsletters":                    true,
	"GET /v1/mail/people":                         true,
	"GET /v1/mail/people/{email}":                 true,
	"POST /v1/mail/logos":                         true,
	"POST /v1/mail/photos":                        true,
	"POST /v1/mail/unread":                        true,
	"GET /v1/mail/files":                          true,
	"GET /v1/mail/templates":                      true,
	"POST /v1/mail/templates":                     true,
	"PUT /v1/mail/templates/{id}":                 true,
	"DELETE /v1/mail/templates/{id}":              true,
	"POST /v1/mail/templates/{id}/fill":           true,
}

// webWindow is what a browser can let the window of the app do: things that need the keys of the
// person, which never leave the computer.
var webWindow = map[string]time.Duration{
	"can":         appWait,
	"ai":          2 * time.Minute,
	"transcribe":  5 * time.Minute,  // a long voice message, on this computer itself
	"hear":        40 * time.Second, // what was just said to hands-free; the speech model may have to load first
	"gifs":        appWait,
	"gif-preview": appWait,
	"gif":         time.Minute,
}

type remoteKey struct{}

// isRemote says that a browser elsewhere asks this.
func isRemote(r *http.Request) bool { return r.Context().Value(remoteKey{}) != nil }

func (s *Server) webMail() bool { return s.Mail != nil && s.Sync != nil && s.Sync.WebMail() }

// canAskForMail: there is mail here, and an app where the person can answer.
func (s *Server) canAskForMail() bool { return s.Mail != nil && s.Sync != nil && !s.AlwaysOn }

func (s *Server) webRoutes(route func(string, handlerFunc)) {
	route("GET /v1/web", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		out := map[string]any{"window": !s.AlwaysOn, "has_mail": s.Mail != nil, "has_calendar": s.Calendar != nil, "calendars": s.calendarsHere(r.Context()), "mail": s.webMail()}
		if s.canAskForMail() {
			out["mail_ask"] = s.Sync.WebMailAsk()
		}
		return out, nil
	})
	route("POST /v1/web/mail/ask", func(http.ResponseWriter, *http.Request) (any, error) {
		if !s.canAskForMail() {
			return nil, &apiError{http.StatusNotFound, "not_found", "This Atrium cannot do that"}
		}
		return map[string]string{"mail_ask": s.Sync.AskWebMail()}, nil
	})
	route("POST /v1/web/window/{call}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		wait, ok := webWindow[r.PathValue("call")]
		if !ok || s.AlwaysOn {
			return nil, &apiError{http.StatusNotFound, "not_found", "This Atrium cannot do that"}
		}
		var in json.RawMessage
		var sound []byte
		var err error
		if r.PathValue("call") == "hear" {
			in, sound, err = saidInBrowser(w, r)
		} else {
			err = decode(w, r, &in)
		}
		if err != nil {
			return nil, err
		}
		out, err := s.askAppFor(r.Context(), wait, "web."+r.PathValue("call"), in, sound)
		if err != nil || out == nil {
			return nil, err
		}
		return out, nil
	})
}

// saidInBrowser takes the recording out of a call to "hear". The window fetches it as a file, so that it
// is not in the events, which are kept for a while. Without a recording the window only gets ready.
func saidInBrowser(w http.ResponseWriter, r *http.Request) (json.RawMessage, []byte, error) {
	var in struct {
		Language string `json:"language"`
		Audio    []byte `json:"audio"`
	}
	if err := decodeUpTo(w, r, &in, maxSaid*3/2); err != nil {
		return nil, nil, err
	}
	if len(in.Audio) > maxSaid {
		return nil, nil, badRequest("That recording is too long.")
	}
	data, err := json.Marshal(map[string]any{"language": in.Language, "sound": len(in.Audio) > 0})
	return data, in.Audio, err
}

func (s *Server) openToBrowser(pattern string) bool {
	return remoteRoutes[pattern] || webRoutes[pattern] || calendarRoutes[pattern] || mailRoutes[pattern] && s.webMail() ||
		s.AlwaysOn && (connectRoutes[pattern] || calendarAccountRoutes[pattern] || moveInRoutes[pattern] || keyRoutes[pattern] || voiceRoutes[pattern])
}

// Remote is the API for a browser elsewhere. It has no check of its own: only the browser
// access uses it, for somebody who proved to have the key of the account.
func (s *Server) Remote() http.Handler {
	mux := s.routes()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := mux.Handler(r); !s.openToBrowser(pattern) {
			writeError(w, http.StatusForbidden, "only_on_computer", "This only works in the Atrium app on your computer")
			return
		}
		mux.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), remoteKey{}, true)))
	})
}
