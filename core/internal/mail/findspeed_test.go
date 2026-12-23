package mail

import (
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"
)

// TestSearchSpeed measures searches in a large archive. It only runs when asked:
// MAIL_FIND=100000 go test -run TestSearchSpeed -v ./internal/mail
func TestSearchSpeed(t *testing.T) {
	n, _ := strconv.Atoi(os.Getenv("MAIL_FIND"))
	if n == 0 {
		t.Skip("set MAIL_FIND to a number of messages")
	}
	s := open(t, t.TempDir())
	for _, q := range []string{
		`INSERT INTO mailboxes (id, kind, provider, name, email, position) VALUES ('m', 'imap', 'imap', 'Work', 'me@example.com', 1)`,
		`INSERT INTO folders (id, mailbox_id, path, name, role, filled_at) VALUES ('i', 'm', 'INBOX', 'INBOX', 'inbox', 1), ('a', 'm', 'Old', 'Old', '', 1), ('t', 'm', 'Trash', 'Trash', 'trash', 1)`,
	} {
		if _, err := s.db.w.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	names := []string{"Noor Visser", "Jonas Peters", "Bakery Van Dam", "Ann Baker", "Tom de Wit"}
	for at := 0; at < n; at += 1000 {
		var list []Message
		texts := map[string]string{}
		for i := at; i < min(n, at+1000); i++ {
			m := Message{ID: fmt.Sprintf("e%d", i), MailboxID: "m", FolderID: "a", uid: uint32(i + 1), messageID: fmt.Sprintf("%d@x", i), Subject: fmt.Sprintf("Report %d of project %d", i, i%997),
				From: Address{names[i%5], fmt.Sprintf("p%d@example.com", i%5)}, To: []Address{{"Me", me}}, Date: time.Now().Add(-time.Duration(n-i) * time.Hour).UnixMilli()}
			texts[m.ID] = fmt.Sprintf("Hello, the meeting about item%d is planned. Please look at the numbers of quarter %d and tell me what you think of them before Friday. Kind regards, %s", i, i%40, names[i%5])
			for w := range 350 { // about 2.5 kB, as mail has
				texts[m.ID] += fmt.Sprintf(" w%d", (i*7919+w*w*104729)%60000)
			}
			list = append(list, m)
		}
		if _, err := s.db.putMessages(t.Context(), list); err != nil {
			t.Fatal(err)
		}
		if err := s.db.putTexts(t.Context(), list, texts); err != nil {
			t.Fatal(err)
		}
	}
	for _, text := range []string{"item4242", "t", "the numbers", "report 5", "the", "meeting", "from:noor", "from:noor meeting quarter 12", "to:nobody@example.com", "to:me project", "after:2020-01-01 before:2020-02-01", "has:file", "zzz"} {
		start := time.Now()
		got := len(s.mustList(t, Query{Text: text, Limit: 50}))
		t.Logf("%-40s %3d in %s", text, got, time.Since(start).Round(100*time.Microsecond))
	}
	var size int64
	_ = s.db.r.QueryRow(`SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()`).Scan(&size)
	t.Logf("%d MB on disk", size>>20)
	start := time.Now()
	list, err := s.Index(t.Context())
	t.Logf("how far the index is: %+v %v in %s", list, err, time.Since(start).Round(100*time.Microsecond))
}
