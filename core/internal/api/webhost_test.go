package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/IAMichan/atrium/core/internal/webhost"
)

func TestWebHostRoutes(t *testing.T) {
	t.Parallel()
	s := &Server{Options: Options{WebHost: webhost.New()}}
	routes := map[string]handlerFunc{}
	s.webHostRoutes(func(pattern string, fn handlerFunc) { routes[pattern] = fn })
	do := func(pattern, id, body string) (any, error) {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		r.SetPathValue("id", id)
		return routes[pattern](httptest.NewRecorder(), r)
	}
	got := make(chan webhost.Event, 1)
	defer s.WebHost.Subscribe("s", func(e webhost.Event) { got <- e })()
	if _, err := do("POST /v1/webhost/events", "", `{"events":[{"session":"s","type":"state","data":{"a":1}}]}`); err != nil {
		t.Fatal(err)
	}
	if e := <-got; e.Type != "state" || string(e.Data) != `{"a":1}` {
		t.Errorf("got %+v", e)
	}

	answer := make(chan string, 1)
	go func() {
		var out string
		if err := s.WebHost.Call(context.Background(), "x", "s", "op", nil, &out); err != nil {
			out = err.Error()
		}
		answer <- out
	}()
	polled, err := do("POST /v1/webhost/poll", "", "")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(polled)
	var list struct{ Commands []webhost.Command }
	if err = json.Unmarshal(raw, &list); err != nil || len(list.Commands) != 1 {
		t.Fatalf("got %s, %v", raw, err)
	}
	if _, err = do("POST /v1/webhost/results/{id}", list.Commands[0].ID, `{"data":"yes"}`); err != nil {
		t.Fatal(err)
	}
	if a := <-answer; a != "yes" {
		t.Errorf("got %q", a)
	}
	if _, err = do("POST /v1/webhost/events", "", "nonsense"); err == nil {
		t.Error("a broken body was accepted")
	}
}
