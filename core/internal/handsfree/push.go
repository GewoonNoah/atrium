package handsfree

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"
)

var pushClient = &http.Client{
	Timeout: 20 * time.Second,
	// The topic is a secret: it does not go to another address.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// push sends a notification to the phone through ntfy, without waiting for it. The text only goes
// along when the person chose that: the server can read it.
func (s *Service) push(title, text, tag string) {
	c := s.Config()
	go func() {
		if err := pushNow(s.ctx, c, title, text, tag); err != nil {
			s.o.Log.Warn().Msg("A notification for the phone could not be sent")
		}
	}()
}

type pushError struct{ status int }

func (e pushError) Error() string { return "The notification server said " + http.StatusText(e.status) }

func pushNow(ctx context.Context, c Config, title, text, tag string) error {
	if !c.PushText {
		title, text = "Atrium", c.Lang.say("Er is nieuws. Vraag Atrium wat je gemist hebt.", "There is news. Ask Atrium what you missed.")
	}
	body := map[string]any{"topic": c.PushTopic, "title": title, "message": text, "tags": []string{tag}, "priority": 4}
	if c.Phone && c.Address != "" {
		// The page starts to talk about the news by itself, where the browser allows that.
		body["click"] = c.Address + "/?start=new"
	}
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.PushServer, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := pushClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<16))
	if res.StatusCode != http.StatusOK {
		return pushError{res.StatusCode}
	}
	return nil
}

// TestPush sends a notification now and says how it went.
func (s *Service) TestPush(ctx context.Context) error {
	c := s.Config()
	return pushNow(ctx, c, "Atrium", c.Lang.say("Gelukt. Zo hoor je straks dat een agent klaar is.", "It works. This is how you hear that an agent is done."), "white_check_mark")
}
