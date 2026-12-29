package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// handsfreeRoutes are for the app: the settings, a turn of the conversation and the work of agents.
// A phone never gets here, it has a listener of its own (handsfree/phone.go).
func (s *Server) handsfreeRoutes(mux *http.ServeMux, route func(string, handlerFunc)) {
	h := s.Handsfree
	if h == nil {
		return
	}
	if s.AlwaysOn {
		h.Use(s.cloudReach(h, mux))
	} else {
		h.Use(s.computerReach(mux))
	}

	route("GET /v1/handsfree", func(http.ResponseWriter, *http.Request) (any, error) { return h.Status(), nil })
	route("PATCH /v1/handsfree", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var p handsfree.Patch
		if err := decode(w, r, &p); err != nil {
			return nil, err
		}
		return orBad(h.Change(p))
	})
	route("POST /v1/handsfree/key", func(http.ResponseWriter, *http.Request) (any, error) { return h.NewKey() })
	// What the client gives to its speech recognition, so it knows who people talk about.
	route("GET /v1/handsfree/names", func(_ http.ResponseWriter, r *http.Request) (any, error) { return h.Names(r.Context()) })
	route("POST /v1/handsfree/turn", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in voiceTurn
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		ctx := context.WithoutCancel(r.Context())
		if in.Helper && s.AlwaysOn {
			ctx = withHelper(ctx, in.Client)
		}
		in.Client = "app:" + in.Client
		return h.Hear(ctx, in.Turn), nil
	})
	route("POST /v1/handsfree/answers/{id}", s.answerVoice)
	route("GET /v1/handsfree/projects", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		list, err := h.Projects(r.Context())
		return map[string]any{"projects": list}, err
	})
	route("GET /v1/handsfree/jobs", func(http.ResponseWriter, *http.Request) (any, error) {
		return map[string]any{"jobs": h.Jobs()}, nil
	})
	route("DELETE /v1/handsfree/jobs/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		if !h.RemoveJob(r.PathValue("id")) {
			return nil, &apiError{http.StatusNotFound, "not_found", "Not found"}
		}
		return nil, nil
	})
	route("POST /v1/handsfree/check", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return orBad[any](nil, h.CheckAddress(r.Context()))
	})
	route("POST /v1/handsfree/push", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return orBad[any](nil, h.TestPush(r.Context()))
	})
}

// voiceRoutes are open as well on an always-on Atrium: with them a browser can do by voice what it can
// do already. The page for a phone, its key, agents and ntfy stay on the computer.
var voiceRoutes = map[string]bool{
	"GET /v1/handsfree":               true,
	"PATCH /v1/handsfree":             true,
	"POST /v1/handsfree/turn":         true,
	"POST /v1/handsfree/answers/{id}": true, // see voicehelp.go
	"GET /v1/handsfree/names":         true,
	"GET /v1/handsfree/jobs":          true,
}

// computerReach works with the chats that the app shows, and lets its window do what needs a key.
func (s *Server) computerReach(mux *http.ServeMux) handsfree.Reach {
	chats := &shownChats{s: s}
	return handsfree.Reach{
		Do: func(ctx context.Context, method, path string, body, out any) error {
			return chats.do(ctx, mux, method, path, body, out)
		},
		AI: func(ctx context.Context, instruction, text string) (string, error) {
			return s.askText(ctx, "voice.ai", map[string]string{"instruction": instruction, "text": text})
		},
		Transcribe: func(ctx context.Context, mediaID string) (string, error) {
			return s.askText(ctx, "voice.transcribe", map[string]string{"media_id": mediaID})
		},
		Mail:  s.sendLetter,
		Chats: chats,
		File:  chats.file,
	}
}

// sendLetter sends a mail that was said and read back, with the signature and the mail it answers under it.
func (s *Server) sendLetter(ctx context.Context, l handsfree.Letter) error {
	if s.Mail == nil {
		return badRequest("There is no mailbox")
	}
	out, err := s.Mail.Validate(ctx, mail.Outgoing{MailboxID: l.MailboxID, To: []mail.Address{{Name: l.ToName, Email: l.ToEmail}},
		Subject: l.Subject, Text: l.Text, ReplyTo: l.ReplyTo}, false)
	if err != nil {
		return err
	}
	box, err := s.Mail.Mailbox(ctx, out.MailboxID)
	if err != nil {
		return err
	}
	if box.Kind != mail.KindWeb {
		if out.Text, err = s.Mail.Finish(ctx, out, true); err != nil {
			return err
		}
	}
	_, err = s.sendMail(ctx, out, box)
	return err
}

// orBad makes an error something for the person instead of for the log.
func orBad[T any](v T, err error) (any, error) {
	if err != nil {
		return nil, badRequest(sentence(err.Error()))
	}
	return v, nil
}

// askText lets the window do something that gives a text back.
func (s *Server) askText(ctx context.Context, call string, data any) (string, error) {
	raw, err := json.Marshal(data)
	if err != nil {
		return "", err
	}
	res, err := s.askApp(ctx, call, raw)
	if err != nil {
		return "", err
	}
	var out struct {
		Text string `json:"text"`
	}
	return out.Text, json.Unmarshal(res, &out)
}

// reply keeps the answer of a call that never leaves this program.
type reply struct {
	head   http.Header
	status int
	body   bytes.Buffer
}

func (r *reply) Header() http.Header { return r.head }
func (r *reply) WriteHeader(status int) {
	if r.status == 0 {
		r.status = status
	}
}

func (r *reply) Write(b []byte) (int, error) {
	r.WriteHeader(http.StatusOK)
	return r.body.Write(b)
}

// doIn calls a route of the API from inside, so it goes by the same rules as a call of the app.
func doIn(ctx context.Context, api http.Handler, method, path string, body, out any) error {
	req, err := inside(ctx, method, path, body)
	if err != nil {
		return err
	}
	res := &reply{head: http.Header{}}
	api.ServeHTTP(res, req)
	return inTo(res.status, res.body.Bytes(), out)
}

// inside makes a request that no network sees.
func inside(ctx context.Context, method, path string, body any) (*http.Request, error) {
	var raw bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&raw).Encode(body); err != nil {
			return nil, err
		}
	}
	return http.NewRequestWithContext(ctx, method, "http://127.0.0.1"+path, &raw)
}

// inTo reads the answer of such a request.
func inTo(status int, body []byte, out any) error {
	if status >= http.StatusBadRequest {
		var problem struct {
			Error struct{ Message string }
		}
		if json.Unmarshal(body, &problem) != nil || problem.Error.Message == "" {
			return errors.New(http.StatusText(status))
		}
		return errors.New(problem.Error.Message)
	}
	if out == nil || len(body) == 0 {
		return nil
	}
	return json.Unmarshal(body, out)
}
