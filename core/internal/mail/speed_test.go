package mail

import (
	"fmt"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

func TestInboxPreviewRequests(t *testing.T) {
	for _, test := range []struct {
		name            string
		size            int
		count, requests int
	}{
		{"small", 100, 40, 1},
		{"large", 250 << 10, 11, 2},
	} {
		t.Run(test.name, func(t *testing.T) {
			p := startProvider(t, modern...)
			body := strings.Repeat("x", test.size)
			for i := range test.count {
				p.deliver(t, "INBOX", plainMail(me, fmt.Sprintf("Preview %d", i), body))
			}
			s := open(t, t.TempDir())
			probeFetch.Lock()
			probeFetch.sets = nil
			probeFetch.Unlock()
			m := p.add(t, s)
			eventually(t, "all previews", func() bool {
				var n int
				return s.db.r.QueryRow(`SELECT COUNT(*) FROM messages WHERE has_body AND unread`).Scan(&n) == nil && n == test.count
			})
			w := s.worker(m.ID)
			f, err := s.db.folderByRole(t.Context(), m.ID, RoleInbox)
			if err != nil {
				t.Fatal(err)
			}
			if err := w.do(t.Context(), func() error { return w.syncFolder(t.Context(), f, true) }); err != nil {
				t.Fatal(err)
			}
			probeFetch.Lock()
			defer probeFetch.Unlock()
			var requests int
			for _, request := range probeFetch.sets {
				if strings.HasPrefix(request, "mail ") {
					requests++
				}
			}
			// One header request. An unchanged inbox needs flags only on refresh.
			if requests != test.requests+1 {
				t.Errorf("got %d requests for headers and bodies: %v", requests, probeFetch.sets)
			}
		})
	}
}

// TestSpeed measures the first sync of a large mailbox. It only runs when asked:
// MAIL_SPEED=5000 go test -run TestSpeed -v ./internal/mail
func TestSpeed(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("MAIL_SPEED"))
	if n == 0 {
		t.Skip("set MAIL_SPEED to a number of messages")
	}
	p := startProvider(t, modern...)
	for i := range n {
		p.deliver(t, "INBOX", fmt.Sprintf("Authentication-Results: mx.example.com; dkim=pass header.d=shop%d.example; spf=pass; dmarc=pass header.from=shop%d.example\nReferences: <a%d@x> <b%d@x>\nList-Id: <news.shop%d.example>\nList-Unsubscribe: <https://shop%d.example/u/%d>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\n", i%50, i%50, i/3, i, i%50, i%50, i)+
			plainMail(fmt.Sprintf("Shop %d <news@shop%d.example>", i%50, i%50), fmt.Sprintf("Number %d", i), "Some text to read."), imap.FlagSeen)
	}
	s := open(t, t.TempDir())
	count := func() (n int) {
		_ = s.db.r.QueryRow(`SELECT COUNT(*) FROM messages`).Scan(&n)
		return n
	}
	start := time.Now()
	m := p.add(t, s)
	for count() < min(n, firstSync) {
		time.Sleep(2 * time.Millisecond)
	}
	t.Logf("first %d messages: %s", firstSync, time.Since(start).Round(time.Millisecond))
	start = time.Now()
	for count() < n {
		if _, err := s.Older(t.Context(), Query{MailboxID: m.ID}); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("all %d messages: %s", n, time.Since(start).Round(time.Millisecond))
	start = time.Now()
	for range 100 {
		s.mustList(t, Query{Limit: 100})
	}
	t.Logf("a page of the inbox: %s", (time.Since(start) / 100).Round(10*time.Microsecond))

	// Time delivery through IDLE, storage and rules up to the notification.
	_, _, events, stop := s.hub.Subscribe(0)
	defer stop()
	var times []time.Duration
	for i := range 5 {
		start = time.Now()
		p.deliver(t, "INBOX", plainMail("test@example.com", fmt.Sprintf("Arrival %d", i), "New"))
		deadline := time.After(5 * time.Second)
		for {
			select {
			case event := <-events:
				if event.Type != "mail.new" {
					continue
				}
			case <-deadline:
				t.Fatal("no notification")
			}
			break
		}
		times = append(times, time.Since(start))
		if got := count(); got != n+i+1 {
			t.Fatalf("got %d messages after delivery %d", got, i)
		}
	}
	slices.Sort(times)
	t.Logf("new mail (median): %s", times[len(times)/2].Round(time.Millisecond))
}
