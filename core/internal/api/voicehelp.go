package api

import (
	"context"
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/handsfree"
)

// Hands-free in the cloud needs an AI for what its rules do not know. With a key the cloud asks the
// service itself. Without one the browser that talks can ask a computer of the person (webWindow), which
// uses the AI that was chosen there, such as Claude Code. The cloud cannot reach that computer by itself.

// helpWait is the longest that anybody waits for the browser. What asks has shorter limits of its own.
const helpWait = 30 * time.Second

// voiceTurn is a sentence, and whether the client that sends it can ask a computer.
type voiceTurn struct {
	handsfree.Turn
	Helper bool `json:"helper"`
}

type voiceHelper struct{}

// withHelper remembers which client can help with what it said.
func withHelper(ctx context.Context, client string) context.Context {
	return context.WithValue(ctx, voiceHelper{}, client)
}

// askVoiceHelper lets the browser that is talking get a text from a computer. It answers false when
// there is a key here, or nobody to ask.
func (s *Server) askVoiceHelper(ctx context.Context, call string, data map[string]string) (string, bool, error) {
	client, _ := ctx.Value(voiceHelper{}).(string)
	if client == "" {
		return "", false, nil
	}
	if key, err := s.key(ctx, keyAI); err != nil || key.Value != "" {
		return "", false, err
	}
	id, answer, done, err := s.voiceCalls.open(nil)
	if err != nil {
		return "", true, err
	}
	defer done()
	s.Hub.Publish("handsfree.ask", map[string]any{"id": id, "client": client, "call": call, "data": data})
	ctx, cancel := context.WithTimeout(ctx, helpWait)
	defer cancel()
	select {
	case a := <-answer:
		if a.Error != "" {
			return "", true, badRequest(a.Error)
		}
		var out said
		err = inTo(http.StatusOK, a.Result, &out)
		return out.Text, true, err
	case <-ctx.Done():
		return "", true, ctx.Err()
	}
}

// answerVoice takes what the browser got from the computer.
func (s *Server) answerVoice(w http.ResponseWriter, r *http.Request) (any, error) {
	var in appAnswer
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if !s.voiceCalls.answer(r.PathValue("id"), in) {
		return nil, &apiError{http.StatusNotFound, "not_found", "Nobody waits for this any more"}
	}
	return nil, nil
}
