package store

import (
	"context"
	"fmt"
	"slices"
	"testing"
)

// stretch is the IDs of a page and whether the timeline goes on before and after it.
func stretch(t *testing.T, s *Store, chats []string, before, after, around int64, limit int) ([]string, bool, bool) {
	t.Helper()
	w, err := s.PageMessages(context.Background(), chats, before, after, around, limit)
	if err != nil {
		t.Fatal(err)
	}
	ids := []string{}
	for _, m := range w.Messages {
		ids = append(ids, m.ID)
	}
	return ids, w.HasMore, w.HasNewer
}

func TestPageMessagesAroundAndAfter(t *testing.T) {
	s := open(t)
	a := dm(t, s, "whatsapp", "bob", "Bob")
	b := dm(t, s, "signal", "bob", "Bob")
	both := []string{a.ID, b.ID}
	// Two chats of one person, three messages in every second.
	all := []string{}
	for i := range 30 {
		chat := a.ID
		if i%2 == 1 {
			chat = b.ID
		}
		id := fmt.Sprintf("m%02d", i)
		add(t, s, NewMessage{ID: id, ChatID: chat, SenderID: "bob", Timestamp: int64(1000 + i/3), Text: "x"})
		all = append(all, id)
	}

	ids, more, newer := stretch(t, s, both, 0, 0, 1004, 4)
	// Two before the moment and two from it on, each made whole up to the next second.
	if !slices.Equal(ids, all[9:15]) || !more || !newer {
		t.Errorf("around: %v %v %v", ids, more, newer)
	}
	if ids, more, newer = stretch(t, s, both, 0, 0, 1000, 4); !slices.Equal(ids, all[:3]) || more || !newer {
		t.Errorf("around the first: %v %v %v", ids, more, newer)
	}
	if ids, more, newer = stretch(t, s, both, 0, 0, 1009, 6); !slices.Equal(ids, all[24:]) || !more || newer {
		t.Errorf("around the last: %v %v %v", ids, more, newer)
	}
	if ids, more, newer = stretch(t, s, both, 1003, 0, 0, 3); !slices.Equal(ids, all[6:9]) || !more || !newer {
		t.Errorf("before: %v %v %v", ids, more, newer)
	}
	if _, _, newer = stretch(t, s, both, 0, 0, 0, 3); newer {
		t.Error("the newest page has nothing newer")
	}

	// Paging forward gets every message once.
	seen := []string{}
	for after, newer := int64(999), true; newer; {
		var page []string
		var more bool
		page, more, newer = stretch(t, s, both, 0, after, 0, 4)
		if more != (after >= 1000) || len(page) == 0 {
			t.Fatalf("after %d: %v, has_more %v", after, page, more)
		}
		seen = append(seen, page...)
		after = must[int64](t)(timeOf(s, page[len(page)-1]))
	}
	if !slices.Equal(seen, all) {
		t.Errorf("paging forward: %v", seen)
	}
}

func timeOf(s *Store, id string) (int64, error) {
	m, err := s.GetMessage(context.Background(), id)
	if err != nil {
		return 0, err
	}
	return m.Timestamp, nil
}
