package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/sqlitedb"
)

var errDisk = errors.New("disk I/O error")

// halfDriver is SQLite on a disk that fails: a query that reads broken gives one row and then an error.
type (
	halfDriver struct{}
	halfConn   struct{ spyConn }
	halfRows   struct {
		driver.Rows
		read int
	}
)

var (
	broken       = "" // set before a query, never during one
	registerHalf sync.Once
)

func (halfDriver) Open(name string) (driver.Conn, error) {
	c, err := sqlitedb.Plain().Open(name)
	return &halfConn{spyConn{c, &recorder{}}}, err
}

func (c *halfConn) QueryContext(ctx context.Context, q string, args []driver.NamedValue) (driver.Rows, error) {
	rows, err := c.spyConn.QueryContext(ctx, q, args)
	if err == nil && broken != "" && strings.Contains(q, broken) {
		rows = &halfRows{Rows: rows}
	}
	return rows, err
}

func (r *halfRows) Next(dest []driver.Value) error {
	if r.read++; r.read > 1 {
		return errDisk
	}
	return r.Rows.Next(dest)
}

// Sync compares the lists with what it sent before, so half a list may never look like a whole one:
// the labels that were not read would be taken off on every computer.
func TestHalfAReadIsAnError(t *testing.T) {
	registerHalf.Do(func() { sql.Register("sqlite-half", halfDriver{}) })
	old := driverName
	driverName = "sqlite-half"
	defer func() { driverName, broken = old, "" }()
	ctx := context.Background()
	s, err := Open(ctx, filepath.Join(t.TempDir(), "half.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	s.bg.Wait()
	l, err := s.SaveLabel(ctx, model.Label{Name: "Work", Color: "blue"})
	if err != nil {
		t.Fatal(err)
	}
	for i := range 3 {
		c := dm(t, s, "whatsapp", fmt.Sprintf("p%d", i), fmt.Sprintf("Person %d", i))
		if _, err = s.SetChatLabels(ctx, c.ID, []string{l.ID}); err != nil {
			t.Fatal(err)
		}
	}
	for _, c := range []struct {
		table string
		read  func() (int, error)
		want  int
	}{
		{"FROM chat_labels ORDER", func() (n int, err error) {
			list, err := s.SyncChats(ctx)
			for _, c := range list {
				n += len(c.Labels)
			}
			return n, err
		}, 3},
		{"FROM identities", func() (n int, err error) {
			list, err := s.People(ctx, "whatsapp", []string{"p0", "p1", "p2"})
			for _, p := range list {
				n += len(p.Name) / len("Person 0")
			}
			return n, err
		}, 3},
		{"FROM contacts c", func() (int, error) { list, err := s.ListContacts(ctx, "Person", 50); return len(list), err }, 3},
	} {
		broken = ""
		if n, err := c.read(); err != nil || n != c.want {
			t.Errorf("%s: %d of %d, %v", c.table, n, c.want, err)
		}
		broken = c.table
		if n, err := c.read(); !errors.Is(err, errDisk) {
			t.Errorf("%s: a read that failed halfway gave %d and %v", c.table, n, err)
		}
	}
}

// Two accounts on one network can meet the same new person at the same moment.
func TestANewPersonTwiceAtTheSameMoment(t *testing.T) {
	s := open(t)
	ctx := context.Background()
	for i := range 50 {
		id := fmt.Sprintf("new%d", i)
		var wg sync.WaitGroup
		for _, in := range []IdentityInput{
			{Network: "whatsapp", RemoteID: id, AccountID: "a1", Name: "Noor Visser"},
			{Network: "whatsapp", RemoteID: id, AccountID: "a2", Handle: "+31600000000"},
		} {
			wg.Go(func() {
				if _, err := s.UpsertIdentity(ctx, in); err != nil {
					t.Error(err)
				}
			})
		}
		wg.Wait()
		p, err := s.People(ctx, "whatsapp", []string{id})
		if err != nil || p[0].Name != "Noor Visser" || p[0].Handle != "+31600000000" {
			t.Fatalf("%+v %v", p, err)
		}
	}
}

func TestEachMessageMissesNothing(t *testing.T) {
	s := open(t)
	ctx := context.Background()
	c := dm(t, s, "whatsapp", "p1", "Noor")
	var batch []NewMessage
	for i := range 1200 {
		batch = append(batch, NewMessage{ID: fmt.Sprintf("m%04d", i), ChatID: c.ID, SenderID: "p1", Timestamp: 1_700_000_000_000 + int64(i/3), Text: "Hi"})
	}
	if _, err := s.InsertMessages(ctx, batch); err != nil {
		t.Fatal(err)
	}
	var got []string
	err := s.EachMessage(ctx, c.ID, func(list []*model.Message) error {
		if len(got) == 0 { // while the first page is written, messages disappear and older ones come in
			if _, err := s.DeleteMessagesBefore(ctx, c.ID, 1_700_000_000_010); err != nil {
				return err
			}
			if _, err := s.InsertMessage(ctx, NewMessage{ID: "old", ChatID: c.ID, SenderID: "p1", Timestamp: 1_600_000_000_000, Text: "Older"}); err != nil {
				return err
			}
		}
		for _, m := range list {
			got = append(got, m.ID)
		}
		return nil
	})
	if err != nil || len(got) != 1200 {
		t.Fatalf("%d messages, %v", len(got), err)
	}
	for i, id := range got {
		if id != batch[i].ID {
			t.Fatalf("message %d is %s", i, id)
		}
	}
}
