package mail

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"image"
	_ "image/gif" // the kinds of pictures that every mail program shows
	_ "image/jpeg"
	_ "image/png"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	maxSignature = 5000
	maxPicture   = 700_000 // it goes along with every mail
	pictureWidth = 400
)

// Signature is what goes under the mail of a mailbox.
type Signature struct {
	Text    string   `json:"text"`
	Picture *Picture `json:"picture,omitempty"`
	// HTML is the same with formatting, and with its pictures in data: addresses. Text says what is
	// in it.
	HTML string `json:"-"`
}

// Picture is a logo or a photo in a signature. In the text of a mail a line says where it goes, so
// that who writes the mail sees it and can take it out.
type Picture struct {
	Name  string `json:"name"`
	Type  string `json:"type"`
	Width int    `json:"width"` // as it is shown, in pixels
	Data  []byte `json:"data"`
}

// Line is what stands for the picture in plain text, like Gmail writes it.
func (p *Picture) Line() string { return "[image: " + p.Name + "]" }

// Full is the signature as text, with the line of the picture.
func (s Signature) Full() string {
	text := strings.TrimSpace(s.Text)
	switch {
	case s.Picture == nil:
		return text
	case text == "":
		return s.Picture.Line()
	}
	return text + "\n\n" + s.Picture.Line()
}

// Under puts the signature under a text. What is there already does not come twice, also not when
// somebody only wrote its first lines, such as "Kind regards,".
func (s Signature) Under(text string) string {
	text, full := strings.TrimRight(text, " \n"), s.Full()
	if full == "" || strings.Contains(oneLine(text), oneLine(full)) {
		return text
	}
	lines := strings.Split(full, "\n")
	for n := len(lines) - 1; n > 0; n-- {
		start := strings.TrimSpace(strings.Join(lines[:n], "\n"))
		if start == "" {
			continue
		}
		if own, ok := strings.CutSuffix(text, start); ok && (own == "" || strings.HasSuffix(own, "\n")) {
			return own + full
		}
	}
	if text == "" {
		return full
	}
	return text + "\n\n" + full
}

var notInName = regexp.MustCompile(`[\[\]<>"\\/]+`)

func checkPicture(p *Picture) error {
	if len(p.Data) > maxPicture {
		return invalid("The picture of a signature can be at most 700 kB")
	}
	size, kind, err := image.DecodeConfig(bytes.NewReader(p.Data))
	if err != nil || size.Width < 1 || size.Height < 1 {
		return invalid("Use a PNG, JPEG or GIF picture")
	}
	p.Type = "image/" + kind
	if p.Name = clip(strings.Join(strings.Fields(notInName.ReplaceAllString(p.Name, " ")), " "), 60); p.Name == "" {
		p.Name = "Logo"
	}
	if p.Width <= 0 {
		p.Width = pictureWidth
	}
	p.Width = min(p.Width, size.Width, 800)
	return nil
}

// Signature gives what goes under the mail of a mailbox; empty is none.
func (s *Service) Signature(ctx context.Context, mailboxID string) (Signature, error) {
	var out Signature
	if _, err := s.db.mailbox(ctx, mailboxID); err != nil {
		return out, err
	}
	err := s.db.r.QueryRowContext(ctx, `SELECT text FROM signatures WHERE mailbox_id = ?`, mailboxID).Scan(&out.Text)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	var p Picture
	err = s.db.r.QueryRowContext(ctx, `SELECT name, type, width, data FROM signature_pictures WHERE mailbox_id = ?`, mailboxID).Scan(&p.Name, &p.Type, &p.Width, &p.Data)
	if err == nil {
		out.Picture = &p
	} else if !errors.Is(err, sql.ErrNoRows) {
		return out, err
	}
	err = s.db.r.QueryRowContext(ctx, `SELECT html FROM signature_html WHERE mailbox_id = ?`, mailboxID).Scan(&out.HTML)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return out, err
}

// SetSignature stores the text of it. The picture stays; formatting belongs to the text it had, so
// with another text that goes.
func (s *Service) SetSignature(ctx context.Context, mailboxID, text string) error {
	old, err := s.Signature(ctx, mailboxID)
	if err != nil {
		return err
	}
	text = clean(text)
	if utf8.RuneCountInString(text) > maxSignature {
		return invalid("Use a signature of at most %d characters", maxSignature)
	}
	if text != old.Text {
		if err = s.PlainSignature(ctx, mailboxID); err != nil {
			return err
		}
	}
	if text == "" {
		_, err = s.db.w.ExecContext(ctx, `DELETE FROM signatures WHERE mailbox_id = ?`, mailboxID)
	} else {
		_, err = s.db.w.ExecContext(ctx, `INSERT OR REPLACE INTO signatures (mailbox_id, text) VALUES (?, ?)`, mailboxID, text)
	}
	return err
}

// SetSignaturePicture stores the picture of it; nil takes it away.
func (s *Service) SetSignaturePicture(ctx context.Context, mailboxID string, p *Picture) error {
	if _, err := s.db.mailbox(ctx, mailboxID); err != nil {
		return err
	}
	if p == nil {
		_, err := s.db.w.ExecContext(ctx, `DELETE FROM signature_pictures WHERE mailbox_id = ?`, mailboxID)
		return err
	}
	if err := checkPicture(p); err != nil {
		return err
	}
	if err := s.PlainSignature(ctx, mailboxID); err != nil {
		return err
	}
	_, err := s.db.w.ExecContext(ctx, `INSERT OR REPLACE INTO signature_pictures (mailbox_id, name, type, width, data) VALUES (?, ?, ?, ?, ?)`, mailboxID, p.Name, p.Type, p.Width, p.Data)
	return err
}
