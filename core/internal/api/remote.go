package api

import "net/http"

// remoteRoutes is what a browser may use that is signed in to the same Atrium account and
// connects through the sync server (internal/webaccess): reading, writing and organising
// chats. A route that is not here is closed, so a new one has to be added on purpose.
//
// Left out: connecting and removing networks, AI agents, importing, backups, cleaning up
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
	"POST /v1/accounts/{id}/chats":               true,
	"GET /v1/accounts/{id}/groups":               true,
	"POST /v1/accounts/{id}/groups":              true,
	"GET /v1/chats":                              true,
	"PATCH /v1/chats":                            true,
	"GET /v1/chats/{id}":                         true,
	"PATCH /v1/chats/{id}":                       true,
	"DELETE /v1/chats/{id}":                      true,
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
	"PUT /v1/chats/{id}/avatar":                  true,
	"DELETE /v1/chats/{id}/avatar":               true,
	"POST /v1/chats/{id}/leave":                  true,
	"POST /v1/chats/{id}/accept":                 true,
	"POST /v1/chats/{id}/block":                  true,
	"POST /v1/chats/{id}/disappearing":           true,
	"POST /v1/chats/{id}/polls":                  true,
	"POST /v1/chats/{id}/location":               true,
	"GET /v1/chats/{id}/receipts":                true,
	"PUT /v1/chats/{id}/labels":                  true,
	"GET /v1/chats/{id}/export":                  true,
	"POST /v1/chats/{id}/scheduled":              true,
	"GET /v1/scheduled":                          true,
	"PATCH /v1/scheduled/{id}":                   true,
	"DELETE /v1/scheduled/{id}":                  true,
	"POST /v1/scheduled/{id}/send":               true,
	"GET /v1/history":                            true,
	"POST /v1/history":                           true,
	"GET /v1/style":                              true,
	"PUT /v1/style":                              true,
	"GET /v1/stats/chats":                        true,
	"GET /v1/stats/years/{year}":                 true,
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
	"GET /v1/contacts":                           true,
	"GET /v1/contacts/{id}":                      true,
	"PATCH /v1/contacts/{id}":                    true,
	"POST /v1/contacts/merge":                    true,
	"POST /v1/contacts/{id}/unmerge":             true,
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
	"POST /v1/push/test":                         true,
	"GET /v1/reminders":                          true,
	"PUT /v1/reminders/{id}":                     true,
	"DELETE /v1/reminders/{id}":                  true,
	"GET /v1/keep":                               true,
	"GET /v1/storage":                            true,
	"GET /v1/media/{id}":                         true,
	"GET /v1/sync/status":                        true,
	"POST /v1/sync/now":                          true,
	"GET /v1/sync/chat-keys":                     true,
	"GET /v1/sync/settings":                      true,
	"PUT /v1/sync/settings":                      true,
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

// Remote is the API for a browser elsewhere. It has no check of its own: only the browser
// access uses it, for somebody who proved to have the key of the account.
func (s *Server) Remote() http.Handler {
	mux := s.routes()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, pattern := mux.Handler(r); !remoteRoutes[pattern] && !(s.AlwaysOn && (connectRoutes[pattern] || moveInRoutes[pattern])) {
			writeError(w, http.StatusForbidden, "only_on_computer", "This only works in the Atrium app on your computer")
			return
		}
		mux.ServeHTTP(w, r)
	})
}
