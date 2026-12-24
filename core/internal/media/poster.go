package media

import (
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

// A poster is the picture of a video before it plays. The core cannot read video, so the app draws
// the first frame and hands it over. It cannot be made again here, so it is not part of the
// thumbnail cache: it stays as long as the video, sealed the way the video is.

const (
	// MaxPosterBytes is the largest picture that is taken for a poster.
	MaxPosterBytes = 1 << 20
	// A poster is never kept wider than the widest thumbnail, or larger than this on a side.
	maxPosterSide = 4096

	postersDir      = "posters"
	sealedPosterDir = "sealed-posters"
)

// ErrBadPoster is for a picture that is not a JPEG of a sensible size.
var ErrBadPoster = errors.New("the poster must be a JPEG of at most 1 MB and 4096 pixels on a side")

func (s *Store) posters() string {
	if s.v != nil {
		return sealedPosterDir
	}
	return postersDir
}

func (s *Store) posterPath(id string) string {
	name := s.v.Name(id)
	return filepath.Join(s.dir, s.posters(), name[:2], name)
}

// posterLabel keeps a sealed poster from being read as the video it belongs to.
func posterLabel(id string) string { return id + ".poster" }

// PutPoster keeps a poster of a stored file. The picture is decoded and encoded again, so nothing
// but its pixels is kept.
func (s *Store) PutPoster(id string, data []byte) error {
	if !s.Has(id) {
		return os.ErrNotExist
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || len(data) > MaxPosterBytes || cfg.Width < 1 || cfg.Height < 1 ||
		cfg.Width > maxPosterSide || cfg.Height > maxPosterSide {
		return ErrBadPoster
	}
	thumbGate.enter()
	defer thumbGate.leave()
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return ErrBadPoster
	}
	var out image.Image = img
	if widest := thumbWidths[len(thumbWidths)-1]; cfg.Width > widest {
		out = scale(img, widest)
	}
	enc, err := encodeJPEG(out)
	if err != nil {
		return err
	}
	if err = s.writeSealed(s.posterPath(id), enc); err != nil {
		return err
	}
	s.removeThumbs(id) // of the poster before
	if s.v != nil {
		return nil
	}
	_ = os.Remove(s.posterPath(id) + sealedExt)
	// The video of a deleted message. Seal writes the sealed copy before it removes the plain one,
	// so asking for the sealed one alone leaves no moment in which a plain poster stays behind.
	if s.Sealed(id) {
		return s.sealPoster(id)
	}
	return nil
}

// Poster opens the poster of a video, at most as wide as the offered width that fits w. It answers
// os.ErrNotExist when there is none.
func (s *Store) Poster(id string, w int) (io.ReadSeekCloser, error) {
	if !s.Has(id) {
		return nil, os.ErrNotExist
	}
	path := s.posterPath(id)
	f, err := s.openFile(path)
	if err != nil {
		if s.v != nil || s.vault == nil {
			return nil, err
		}
		return s.vault.OpenFile(path+sealedExt, posterLabel(id))
	}
	w = ThumbWidth(w)
	cfg, err := jpeg.DecodeConfig(f)
	// No smaller copy of the poster of a deleted message goes in the cache.
	if err == nil && cfg.Width > w && s.Plain(id) {
		if small, serr := s.posterThumb(id, w); serr == nil {
			_ = f.Close()
			return s.openFile(small)
		}
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

func (s *Store) posterThumb(id string, w int) (string, error) {
	base := s.thumbBase(id, "p"+strconv.Itoa(w))
	if path, _, found, err := cached(base); found {
		return path, err
	}
	path, _, err := s.requested(base, func() (string, error) {
		f, err := s.openFile(s.posterPath(id))
		if err != nil {
			return "", err
		}
		defer func() { _ = f.Close() }()
		img, err := jpeg.Decode(f)
		if err != nil {
			return "", err
		}
		data, err := encodeJPEG(scale(img, w))
		if err != nil {
			return "", err
		}
		return base + ".jpg", s.writeSealed(base+".jpg", data)
	})
	return path, err
}

// sealPoster encrypts the poster of a video that is encrypted because it is only kept.
func (s *Store) sealPoster(id string) error {
	path := s.posterPath(id)
	plain, err := os.ReadFile(path) // #nosec G304 -- made of a checked id
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	err = s.writeThrough(path+sealedExt, func(w io.Writer) error {
		return s.vault.SealStream(w, bytes.NewReader(plain), posterLabel(id))
	})
	if err != nil {
		return err
	}
	if err = os.Remove(path); errors.Is(err, os.ErrNotExist) {
		return nil // sealed by somebody else at the same moment
	}
	return err
}

func (s *Store) removePoster(id string) error {
	for _, name := range []string{s.posterPath(id), s.posterPath(id) + sealedExt} {
		if err := os.Remove(name); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

// PosterSize is what the poster of a file takes on the disk, 0 when it has none.
func (s *Store) PosterSize(id string) (n int64) {
	if !validID.MatchString(id) {
		return 0
	}
	for _, name := range []string{s.posterPath(id), s.posterPath(id) + sealedExt} {
		if st, err := os.Stat(name); err == nil {
			n += st.Size()
		}
	}
	return n
}

// PostersSize is what all posters take on the disk.
func (s *Store) PostersSize() int64 { return treeSize(filepath.Join(s.dir, s.posters())) }
