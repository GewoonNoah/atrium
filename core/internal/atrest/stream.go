package atrest

import (
	"bytes"
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"io"

	"golang.org/x/crypto/chacha20poly1305"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
)

// Photos, films and other large files are sealed in pieces, so that any part can be read without the
// rest. Every file has a key of its own. The nonce of a piece is its number, and says whether it is
// the last one: pieces cannot be left out, moved or cut off without it showing.
//
//	"ATRMEDI1" | salt (16) | piece | piece | ...   a piece is 64 KiB, sealed with XChaCha20-Poly1305
const (
	streamMagic = "ATRMEDI1"
	saltSize    = 16
	headSize    = int64(len(streamMagic) + saltSize)
	pieceSize   = 64 << 10
	sealedSize  = pieceSize + chacha20poly1305.Overhead
)

func (v *Vault) streamCipher(salt []byte) cipher.AEAD {
	c, err := chacha20poly1305.NewX(derive(v.key, salt, "atrium-vault/v1/stream", KeySize))
	if err != nil {
		panic(err) // only for a key of the wrong length
	}
	return c
}

func pieceNonce(n int64, last bool) []byte {
	b := make([]byte, chacha20poly1305.NonceSizeX)
	binary.LittleEndian.PutUint64(b, uint64(n))
	if last {
		b[8] = 1
	}
	return b
}

type streamWriter struct {
	w   io.Writer
	c   cipher.AEAD
	n   int64
	buf []byte
}

// NewWriter seals what is written to w. Close writes the last piece; it does not close w.
func (v *Vault) NewWriter(w io.Writer) (io.WriteCloser, error) {
	if v == nil {
		return passWriter{w}, nil
	}
	salt := crypt.Random(saltSize)
	if _, err := w.Write(append([]byte(streamMagic), salt...)); err != nil {
		return nil, err
	}
	return &streamWriter{w: w, c: v.streamCipher(salt), buf: make([]byte, 0, sealedSize)}, nil
}

type passWriter struct{ io.Writer }

func (passWriter) Close() error { return nil }

func (s *streamWriter) Write(p []byte) (int, error) {
	done := 0
	for len(p) > 0 {
		if len(s.buf) == pieceSize { // there is more, so it is not the last one
			if err := s.flush(false); err != nil {
				return done, err
			}
		}
		n := copy(s.buf[len(s.buf):pieceSize], p)
		s.buf = s.buf[:len(s.buf)+n]
		p, done = p[n:], done+n
	}
	return done, nil
}

func (s *streamWriter) flush(last bool) error {
	_, err := s.w.Write(s.c.Seal(s.buf[:0], pieceNonce(s.n, last), s.buf, nil))
	s.n++
	s.buf = s.buf[:0]
	return err
}

func (s *streamWriter) Close() error { return s.flush(true) }

// Reader reads what NewWriter sealed, from any place.
type Reader struct {
	r    io.ReaderAt
	c    cipher.AEAD
	size int64 // of what is in it
	last int64 // number of the last piece
	pos  int64
	have int64 // number of the piece in buf, or -1
	buf  []byte
	raw  []byte
}

// NewReader is for a sealed file of the given size on the disk.
func (v *Vault) NewReader(r io.ReaderAt, size int64) (*Reader, error) {
	head := make([]byte, headSize)
	if _, err := r.ReadAt(head, 0); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	body := size - headSize
	if v == nil || body < chacha20poly1305.Overhead || !bytes.HasPrefix(head, []byte(streamMagic)) {
		return nil, ErrDamaged
	}
	pieces := (body + sealedSize - 1) / sealedSize
	plain := body - pieces*chacha20poly1305.Overhead
	// Only an empty file ends with an empty piece.
	if end := body - (pieces-1)*sealedSize; end < chacha20poly1305.Overhead || end == chacha20poly1305.Overhead && pieces > 1 {
		return nil, ErrDamaged
	}
	return &Reader{r: r, c: v.streamCipher(head[len(streamMagic):]), size: plain, last: pieces - 1, have: -1, raw: make([]byte, sealedSize)}, nil
}

func (s *Reader) Size() int64 { return s.size }

func (s *Reader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if s.pos >= s.size && (s.size > 0 || s.have == 0) {
		return 0, io.EOF
	}
	n := s.pos / pieceSize
	if s.have != n {
		if err := s.load(n); err != nil {
			return 0, err
		}
	}
	got := copy(p, s.buf[s.pos-n*pieceSize:])
	s.pos += int64(got)
	if got == 0 {
		return 0, io.EOF
	}
	return got, nil
}

func (s *Reader) load(n int64) error {
	s.have = -1
	size := min(pieceSize, s.size-n*pieceSize) + chacha20poly1305.Overhead
	if _, err := s.r.ReadAt(s.raw[:size], headSize+n*sealedSize); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	plain, err := s.c.Open(s.raw[:0], pieceNonce(n, n == s.last), s.raw[:size], nil)
	if err != nil {
		return ErrDamaged
	}
	s.buf, s.have = plain, n
	return nil
}

func (s *Reader) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += s.pos
	case io.SeekEnd:
		offset += s.size
	}
	if offset < 0 {
		return 0, errors.New("vault: a place before the start")
	}
	s.pos = offset
	return offset, nil
}
