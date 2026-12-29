package sync

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg" // what a background can be
	"regexp"

	_ "golang.org/x/image/webp" // what a background can be

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Pictures of the person for behind the chats. The settings only have the id of the one that is on;
// the pictures travel here, each in a record of its own. A picture never changes: another one has
// another id. The app makes the copy that goes here small enough for one record.

const (
	typeBackground = "bg"
	// MaxBackground is how large a picture can be: in base64 it has to fit in one record.
	MaxBackground = 180 << 10
	// maxBackgrounds is what two devices can have together that both were full before they synced.
	maxBackgrounds    = 48
	maxBackgroundSide = 2560
)

var backgroundID = regexp.MustCompile(`^photo-[a-z0-9]{6,20}$`)

// Errors of PutBackground.
var (
	ErrBackground      = errors.New("That is not a picture that can be a background")
	ErrBackgroundsFull = errors.New("There are too many backgrounds. Remove one first.")
)

func backgroundOK(id string, data []byte) bool {
	if !backgroundID.MatchString(id) || len(data) == 0 || len(data) > MaxBackground {
		return false
	}
	// Only the size is read: a small file can claim to be enormous.
	size, kind, err := image.DecodeConfig(bytes.NewReader(data))
	return err == nil && (kind == "webp" || kind == "jpeg") &&
		size.Width > 0 && size.Height > 0 && size.Width <= maxBackgroundSide && size.Height <= maxBackgroundSide
}

// Backgrounds gives the ids of the pictures, the oldest first.
func (e *Engine) Backgrounds() ([]string, error) {
	rows, err := e.st.sql.Query(`SELECT id FROM backgrounds ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// Background gives one picture; sql.ErrNoRows when it is not there.
func (e *Engine) Background(id string) (data []byte, err error) {
	err = e.st.sql.QueryRow(`SELECT data FROM backgrounds WHERE id = ?`, id).Scan(&data)
	return data, err
}

// PutBackground keeps a picture and sends it to the other devices.
func (e *Engine) PutBackground(id string, data []byte) error {
	if !backgroundOK(id, data) {
		return ErrBackground
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	var others int
	if err := e.st.sql.QueryRow(`SELECT count(*) FROM backgrounds WHERE id <> ?`, id).Scan(&others); err != nil {
		return err
	}
	if others >= maxBackgrounds {
		return ErrBackgroundsFull
	}
	// Two screens can both send a smaller copy of the same picture: the first one stays.
	if _, err := e.st.sql.Exec(`INSERT INTO backgrounds (id, data) VALUES (?, ?) ON CONFLICT (id) DO NOTHING`, id, data); err != nil {
		return err
	}
	e.backgroundsChanged()
	e.Kick()
	return nil
}

// RemoveBackground removes a picture, here and on the other devices.
func (e *Engine) RemoveBackground(id string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.dropBackground(id); err != nil {
		return err
	}
	e.Kick()
	return nil
}

func (e *Engine) dropBackground(id string) error {
	if _, err := e.st.sql.Exec(`DELETE FROM backgrounds WHERE id = ?`, id); err != nil {
		return err
	}
	e.backgroundsChanged()
	return nil
}

func (e *Engine) backgroundsChanged() {
	if e.Hub != nil {
		e.Hub.Publish("sync.backgrounds", map[string]any{})
	}
}

type backgroundDomain struct{ e *Engine }

func (backgroundDomain) typ() string                 { return typeBackground }
func (backgroundDomain) absent() int                 { return absentDelete }
func (backgroundDomain) begin(context.Context) error { return nil }

func (d backgroundDomain) scan(context.Context) (map[string]map[string]json.RawMessage, error) {
	ids, err := d.e.Backgrounds()
	if err != nil {
		return nil, err
	}
	out := map[string]map[string]json.RawMessage{}
	for _, id := range ids {
		// It never changes, so what the record has is what is here. That saves reading them all in
		// every round.
		if r := d.e.recs[typeBackground+"|"+id]; r != nil && r.Fields["img"].A != nil {
			out[id] = map[string]json.RawMessage{"img": r.Fields["img"].A}
			continue
		}
		data, err := d.e.Background(id)
		if err != nil {
			return nil, err
		}
		out[id] = map[string]json.RawMessage{"img": jb(data)}
	}
	return out, nil
}

func (d backgroundDomain) apply(_ context.Context, items []item) (map[string][]string, error) {
	done := map[string][]string{}
	for _, it := range items {
		data, err := base64.StdEncoding.DecodeString(str(it.vals["img"]))
		if err != nil || !backgroundOK(it.key, data) {
			continue // not one that Atrium made
		}
		if _, err = d.e.st.sql.Exec(`INSERT INTO backgrounds (id, data) VALUES (?, ?)
			ON CONFLICT (id) DO UPDATE SET data = excluded.data`, it.key, data); err != nil {
			return nil, err
		}
		done[it.key] = it.changed
	}
	if len(done) > 0 {
		d.e.backgroundsChanged()
	}
	return done, nil
}

func (d backgroundDomain) remove(_ context.Context, key string) error { return d.e.dropBackground(key) }

// roomForBackgrounds is how many bytes of pictures can still go to the server. They leave a quarter
// of the account free: a full one refuses everything, and the rest matters more.
func (e *Engine) roomForBackgrounds(ctx context.Context) int64 {
	e.refreshAccount(ctx)
	s := e.snapshot()
	return s.QuotaBytes/4*3 - s.UsedBytes
}

// batch is how many of the items go in one request.
func batch(items []proto.PushItem) int {
	size := 0
	for i, it := range items {
		if size += len(it.Blob); i == maxItems || i > 0 && size > maxBatch {
			return i
		}
	}
	return len(items)
}
