package mail

import (
	"testing"
	"time"
)

func TestRefreshingFreshMailKeepsIdle(t *testing.T) {
	p := startProvider(t, modern...)
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "waiting for mail", func() bool { return p.idleStarts.Load() > 0 })
	stops := p.idleStops.Load()
	for range 3 {
		if err := s.Refresh(t.Context(), Query{MailboxID: m.ID, Role: RoleInbox}); err != nil {
			t.Fatal(err)
		}
	}
	if n := p.idleStops.Load() - stops; n != 0 {
		t.Errorf("left IDLE %d times to refresh a fresh inbox", n)
	}
	p.deliver(t, "INBOX", plainMail(me, "After refresh", "x"))
	eventually(t, "new mail after refresh", func() bool { return len(s.mustList(t, Query{})) == 1 })
}

// A mailbox where nothing happens has to be silent: with ten of them every needless question counts.
func TestAQuietMailboxIsQuiet(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("ann@example.com", "One", "x"))
	dir := t.TempDir()
	s := open(t, dir)
	m := p.add(t, s)
	eventually(t, "the message", func() bool { l := s.mustList(t, Query{}); return len(l) == 1 && l[0].Snippet != "" })
	_ = s.Close()
	s = open(t, dir)
	eventually(t, "the connection", func() bool { b, _ := s.Mailbox(t.Context(), m.ID); return b.State == StateConnected })
	time.Sleep(time.Second)
	last := func() (at time.Time) {
		w := s.worker(m.ID)
		if err := w.do(t.Context(), func() error {
			for _, at = range w.synced {
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		return at
	}
	before := last()
	time.Sleep(time.Second)
	if after := last(); !after.Equal(before) {
		t.Errorf("it looked again after %s without a reason", after.Sub(before))
	}
}

// Mail that comes in while another folder is open shows up right after, not at the next full look.
func TestNewMailWhileInAnotherFolder(t *testing.T) {
	p := startProvider(t, modern...)
	p.deliver(t, "INBOX", plainMail("ann@example.com", "One", "x"))
	s := open(t, t.TempDir())
	m := p.add(t, s)
	eventually(t, "the message", func() bool { l := s.mustList(t, Query{}); return len(l) == 1 && l[0].Snippet != "" })
	sent, err := s.db.folderByRole(t.Context(), m.ID, RoleSent)
	if err != nil {
		t.Fatal(err)
	}
	w := s.worker(m.ID)
	if err = w.do(t.Context(), func() error {
		if _, err := w.open(sent); err != nil {
			return err
		}
		p.deliver(t, "INBOX", plainMail("ann@example.com", "Two", "x"))
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the second message", func() bool { return len(s.mustList(t, Query{})) == 2 })
}
