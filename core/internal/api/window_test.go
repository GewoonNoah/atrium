package api_test

import (
	"fmt"
	"testing"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestMessagesAroundAndAfter(t *testing.T) {
	t.Parallel()
	ts := serve(t)
	id := chatNamed(t, ts, "Sunday football").ID
	all := messages(t, ts, id)
	type page struct {
		Messages []model.Message `json:"messages"`
		HasMore  *bool           `json:"has_more"`
		HasNewer *bool           `json:"has_newer"`
	}
	ask := func(query string) page {
		var p page
		if code := call(t, ts, "GET", "/v1/messages?chat_ids="+id+query, nil, &p); code != 200 || p.HasMore == nil || p.HasNewer == nil {
			t.Fatalf("%s: %d %+v", query, code, p)
		}
		return p
	}
	first, last := all[0], all[len(all)-1]
	around := ask(fmt.Sprintf("&around=%d&limit=2", first.Timestamp))
	if len(around.Messages) == 0 || around.Messages[0].ID != first.ID || *around.HasMore || !*around.HasNewer {
		t.Errorf("around the first: %+v", around)
	}
	after := ask(fmt.Sprintf("&after=%d", first.Timestamp))
	if len(after.Messages) == 0 || after.Messages[len(after.Messages)-1].ID != last.ID || !*after.HasMore || *after.HasNewer {
		t.Errorf("after the first: %+v", after)
	}
	if code := call(t, ts, "GET", "/v1/messages?chat_ids="+id+"&before=5&around=5", nil, nil); code != 400 {
		t.Errorf("two directions at once: %d", code)
	}
}
