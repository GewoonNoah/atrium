package mail

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"image"
	rgb "image/color"
	"image/jpeg"
	"strings"
	"time"

	"golang.org/x/image/draw"
)

const (
	photosAsked  = 200 // addresses in one question
	photosPut    = 100 // photos in one report of the app
	photoSize    = 120 // sharp at the largest size it is shown at
	photoQuality = 85
	photoKept    = 180 * 24 * time.Hour // after the page last showed it
	photoAddress = "data:image/jpeg;base64,"
)

// SenderPhoto is the photo that an organisation has of somebody in Microsoft 365.
type SenderPhoto struct {
	Email string `json:"email"`
	Photo string `json:"photo"` // a data address; empty when there is none any more
}

// PagePhoto is a photo as the page of a web mailbox loaded it. Without data the page heard that this
// person has none.
type PagePhoto struct {
	Email string `json:"email"`
	Data  []byte `json:"data"`
}

// SenderPhotos gives the photos that are here of these addresses. Others come when the page of a web
// mailbox shows them, each with a mail.photo event.
func (s *Service) SenderPhotos(ctx context.Context, emails []string) ([]SenderPhoto, error) {
	if len(emails) > photosAsked {
		return nil, invalid("Ask for at most %d addresses at once", photosAsked)
	}
	out := []SenderPhoto{}
	for _, e := range emails {
		e = strings.ToLower(strings.TrimSpace(e))
		photo, err := photoOf(ctx, s.db.r, e)
		if err != nil {
			return nil, err
		}
		if photo != "" {
			out = append(out, SenderPhoto{e, photo})
		}
	}
	return out, nil
}

type rowQuerier interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// photoOf is the newest photo of an address, or "".
func photoOf(ctx context.Context, q rowQuerier, email string) (photo string, err error) {
	err = q.QueryRowContext(ctx, `SELECT photo FROM sender_photos WHERE email = ? ORDER BY seen DESC LIMIT 1`, email).Scan(&photo)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return photo, err
}

// PutPhotos keeps what the page of a web mailbox loaded.
func (s *Service) PutPhotos(ctx context.Context, mailboxID string, photos []PagePhoto) error {
	if err := s.webMailbox(ctx, mailboxID); err != nil {
		return err
	}
	if len(photos) > photosPut {
		return invalid("Give at most %d photos at once", photosPut)
	}
	var changed []SenderPhoto
	err := s.db.tx(ctx, func(tx *sql.Tx) error {
		now := time.Now()
		for _, p := range photos {
			email, err := cleanAddress(p.Email)
			if err != nil {
				continue
			}
			email = strings.ToLower(email)
			before, err := photoOf(ctx, tx, email)
			if err != nil {
				return err
			}
			if len(p.Data) == 0 {
				_, err = tx.ExecContext(ctx, `DELETE FROM sender_photos WHERE email = ? AND mailbox_id = ?`, email, mailboxID)
			} else if photo := makePhoto(p.Data); photo != "" {
				_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO sender_photos (email, mailbox_id, photo, seen) VALUES (?, ?, ?, ?)`,
					email, mailboxID, photo, now.UnixMilli())
			}
			if err != nil {
				return err
			}
			after, err := photoOf(ctx, tx, email)
			if err != nil {
				return err
			}
			if after != before {
				changed = append(changed, SenderPhoto{email, after})
			}
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sender_photos WHERE seen < ?`, now.Add(-photoKept).UnixMilli())
		return err
	})
	if err != nil {
		return err
	}
	for _, p := range changed {
		s.hub.Publish("mail.photo", p)
	}
	return nil
}

// makePhoto makes a small square of the middle of a picture, or "" when it is none. It is made anew,
// so nothing else that was in the file is kept.
func makePhoto(data []byte) string {
	w, h := pictureSize(data)
	if len(data) > maxLogo || w < 16 || h < 16 || w > maxLogoPixels/h {
		return ""
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return ""
	}
	b := src.Bounds()
	side := min(b.Dx(), b.Dy())
	at := b.Min.Add(image.Pt((b.Dx()-side)/2, (b.Dy()-side)/2))
	out := image.NewRGBA(image.Rect(0, 0, photoSize, photoSize))
	draw.Draw(out, out.Bounds(), image.NewUniform(rgb.White), image.Point{}, draw.Src)
	draw.CatmullRom.Scale(out, out.Bounds(), src, image.Rectangle{Min: at, Max: at.Add(image.Pt(side, side))}, draw.Over, nil)
	var buf bytes.Buffer
	if err = jpeg.Encode(&buf, out, &jpeg.Options{Quality: photoQuality}); err != nil {
		return ""
	}
	return photoAddress + base64.StdEncoding.EncodeToString(buf.Bytes())
}
