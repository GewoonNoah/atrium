package vault

import (
	"crypto/cipher"
	"encoding/binary"
	"errors"
	"io"
	"os"
)

// A sealed file is a header, a random prefix and pieces of 64 KiB that are each sealed with
// XChaCha20-Poly1305. The number of a piece and whether it is the last are in its nonce, so a file
// that was cut short or reordered does not open, and a video can be played from any point.
const (
	magic      = "ATRIUMKEPT1\n"
	pieceSize  = 64 << 10
	overhead   = 16
	prefixSize = 24 - 8 - 1
	headerSize = int64(len(magic) + prefixSize)
)

func nonce(prefix []byte, n int64, last bool) []byte {
	out := make([]byte, 0, 24)
	out = append(out, prefix...)
	out = binary.BigEndian.AppendUint64(out, uint64(n)) // #nosec G115 -- never negative
	if last {
		return append(out, 1)
	}
	return append(out, 0)
}

// SealStream encrypts r into w. Open the result with OpenFile and the same label.
func (v *Vault) SealStream(w io.Writer, r io.Reader, label string) error {
	a, err := v.key()
	if err != nil {
		return err
	}
	prefix, err := random(prefixSize)
	if err != nil {
		return err
	}
	if _, err = w.Write(append([]byte(magic), prefix...)); err != nil {
		return err
	}
	// One piece is read ahead: only then is it known which one is the last.
	cur, next := make([]byte, pieceSize), make([]byte, pieceSize)
	n, err := full(r, cur)
	if err != nil {
		return err
	}
	for i := int64(0); ; i++ {
		m, err := full(r, next)
		if err != nil {
			return err
		}
		if _, err = w.Write(a.Seal(nil, nonce(prefix, i, m == 0), cur[:n], []byte(label))); err != nil {
			return err
		}
		if m == 0 {
			return nil
		}
		cur, next, n = next, cur, m
	}
}

func full(r io.Reader, p []byte) (int, error) {
	n, err := io.ReadFull(r, p)
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
		err = nil
	}
	return n, err
}

// File reads a sealed file as if it were not.
type File struct {
	f      *os.File
	aead   cipher.AEAD
	prefix []byte
	label  []byte
	size   int64 // of what is in it
	pieces int64
	pos    int64
	at     int64 // the piece in buf, -1 for none
	buf    []byte
}

// OpenFile opens a file that SealStream made.
func (v *Vault) OpenFile(path, label string) (*File, error) {
	a, err := v.key()
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path) // #nosec G304 -- built by the media store
	if err != nil {
		return nil, err
	}
	out, err := newFile(f, a, label)
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return out, nil
}

func newFile(f *os.File, a cipher.AEAD, label string) (*File, error) {
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	head := make([]byte, headerSize)
	if _, err = f.ReadAt(head, 0); err != nil || string(head[:len(magic)]) != magic {
		return nil, ErrOpen
	}
	body := st.Size() - headerSize
	pieces := (body + pieceSize + overhead - 1) / (pieceSize + overhead)
	if pieces == 0 || body < pieces*overhead {
		return nil, ErrOpen
	}
	out := &File{f: f, aead: a, prefix: head[len(magic):], label: []byte(label), size: body - pieces*overhead, pieces: pieces, at: -1}
	// The last piece proves that the size is right.
	return out, out.load(pieces - 1)
}

func (f *File) load(i int64) error {
	if f.at == i {
		return nil
	}
	raw := make([]byte, pieceSize+overhead)
	n, err := f.f.ReadAt(raw, headerSize+i*(pieceSize+overhead))
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	out, err := f.aead.Open(raw[:0], nonce(f.prefix, i, i == f.pieces-1), raw[:n], f.label)
	if err != nil {
		return ErrOpen
	}
	f.at, f.buf = i, out
	return nil
}

func (f *File) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if f.pos >= f.size {
		return 0, io.EOF
	}
	if err := f.load(f.pos / pieceSize); err != nil {
		return 0, err
	}
	n := copy(p, f.buf[f.pos%pieceSize:])
	f.pos += int64(n)
	return n, nil
}

func (f *File) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += f.pos
	case io.SeekEnd:
		offset += f.size
	}
	if offset < 0 {
		return 0, errors.New("seek before the start")
	}
	f.pos = offset
	return offset, nil
}

func (f *File) Close() error { return f.f.Close() }

// Size is the size of what is in the file.
func (f *File) Size() int64 { return f.size }
