package mail

import (
	"testing"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/events"
)

// The demo is what people try first and what the screenshots and the smoke test of the app use.
func TestRichDemo(t *testing.T) {
	s, err := Open(t.Context(), Options{Log: zerolog.Nop(), Hub: events.NewHub(), Dir: t.TempDir(), Demo: true, Rich: true})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if err = s.Start(t.Context()); err != nil {
		t.Fatal(err)
	}
	o, err := s.Overview(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(o.Unread.Messages) == 0 || o.Unread.Lists == 0 || len(o.Waiting.Due) != 1 || len(o.Planned) != 5 || o.Snoozed.Total != 1 || len(o.Trouble) != 2 {
		t.Errorf("overview: %+v", o)
	}
	id := func(subject, email string) string {
		p, err := s.List(t.Context(), Query{Text: subject, Limit: 50})
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range p.Messages {
			if m.From.Email == email {
				return m.ID
			}
		}
		t.Fatalf("%s is not there", subject)
		return ""
	}
	if in, err := s.Insight(t.Context(), id("sign-in code", "security@cloudvault.example")); err != nil || in.Code == nil || in.Code.Text != "482913" {
		t.Errorf("code: %+v %v", in, err)
	}
	if in, err := s.Insight(t.Context(), id("New bank account", "noor.visser@fastmail-secure.example")); err != nil || len(in.Warnings) < 2 {
		t.Errorf("warnings: %+v %v", in, err)
	}
	photos := id("Photos launch", "noor@example.com")
	if list, err := s.Conversation(t.Context(), photos, false); err != nil || len(list) != 4 {
		t.Errorf("conversation: %d %v", len(list), err)
	}
	news, err := s.Newsletters(t.Context(), "")
	if err != nil || len(news) != 4 {
		t.Fatalf("newsletters: %+v %v", news, err)
	}
	if l, err := s.PlanLeave(t.Context(), news[0].MessageID); err != nil || l.Way != LeaveOneClick {
		t.Errorf("leaving %s: %+v %v", news[0].From.Name, l, err)
	}
	log, err := s.RuleLog(t.Context())
	if err != nil || len(log) != 1 {
		t.Fatalf("log: %+v %v", log, err)
	}
	if n, err := s.UndoRules(t.Context(), []int64{log[0].N}, ""); err != nil || n != 1 {
		t.Errorf("undo: %d %v", n, err)
	}
}
