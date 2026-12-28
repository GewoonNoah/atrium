package media

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"path/filepath"
	"sync"
	"time"
)

const (
	// DefaultMaxFile is the largest file Atrium keeps, in either direction, unless a network
	// allows less. Normal long videos are far below it.
	DefaultMaxFile int64 = 2 << 30
	// DefaultMinFree is the free disk space below which nothing is downloaded by itself.
	DefaultMinFree uint64 = 2 << 30
)

// What was refused, for the app to show per attachment.
const (
	ReasonTooLarge = "too_large"
	ReasonLowDisk  = "low_disk"
)

// ErrTooLarge and ErrLowDisk match a *Refusal with errors.Is.
var (
	ErrTooLarge = errors.New("media: file too large")
	ErrLowDisk  = errors.New("media: not enough free disk space")
)

// ErrGone is what a retry says when the download cannot be started again from here.
var ErrGone = errors.New("This file can no longer be fetched from here, for example because Atrium was restarted. Open it in the network's own app.")

// Refusal says why a file was not stored. Nothing that is already stored is touched.
type Refusal struct {
	Reason string
	Size   int64 // the size of the file, when known
	Limit  int64 // the limit that was hit: the largest file, or the free space that is kept
	Full   bool  // with ReasonLowDisk: Limit is the room for all files of this Atrium together
}

func (e *Refusal) Error() string {
	switch e.Reason {
	case ReasonTooLarge:
		if e.Size > 0 {
			return fmt.Sprintf("This file is %s. Atrium keeps files up to %s.", Human(e.Size), Human(e.Limit))
		}
		return fmt.Sprintf("This file is larger than the %s Atrium keeps.", Human(e.Limit))
	default:
		if e.Full {
			return fmt.Sprintf("Not stored: this Atrium has room for %s of files, and that is full.", Human(e.Limit))
		}
		return fmt.Sprintf("Not downloaded: less than %s is free on this disk. Free some space and try again.", Human(e.Limit))
	}
}

func (e *Refusal) Is(target error) bool {
	return (target == ErrTooLarge && e.Reason == ReasonTooLarge) || (target == ErrLowDisk && e.Reason == ReasonLowDisk)
}

// Human writes a size the way people read it (decimal units).
func Human(n int64) string {
	const k = 1000.0
	f := float64(n)
	switch {
	case f >= k*k*k:
		return fmt.Sprintf("%.1f GB", f/(k*k*k))
	case f >= k*k:
		return fmt.Sprintf("%.0f MB", f/(k*k))
	case f >= k:
		return fmt.Sprintf("%.0f kB", f/k)
	}
	return fmt.Sprintf("%d bytes", n)
}

// SetLimits changes the largest file and the free space that is kept (0 keeps the current value).
func (s *Store) SetLimits(maxFile int64, minFree uint64) {
	if maxFile > 0 {
		s.maxFile = maxFile
	}
	if minFree > 0 {
		s.minFree = minFree
	}
}

// SetRoom sets how much all files may take together (0 is no limit). It is for a disk that is shared
// with others.
func (s *Store) SetRoom(most int64) { s.room.most = most }

// room is how much the files take. Counting them all takes a while, so it is done once in a time, and
// what is stored in between is added.
type room struct {
	most int64

	mu   sync.Mutex
	at   time.Time
	used int64
}

const (
	recount     = 10 * time.Minute
	recountFull = time.Minute // when it is full: files may have been removed
)

func (s *Store) checkQuota(incoming int64) error {
	r := &s.room
	if r.most <= 0 {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	full := r.used+max(incoming, 0) > r.most
	if age := time.Since(r.at); age > recount || (full && age > recountFull) {
		r.used = 0
		_ = filepath.WalkDir(s.dir, func(path string, d fs.DirEntry, err error) error {
			if err == nil && d.IsDir() && path == filepath.Join(s.dir, "tmp") {
				return filepath.SkipDir
			}
			if err == nil && !d.IsDir() {
				if info, err := d.Info(); err == nil {
					r.used += info.Size()
				}
			}
			return nil // one that is gone in the meantime does not count
		})
		r.at = time.Now()
	}
	if r.used+max(incoming, 0) > r.most {
		return &Refusal{Reason: ReasonLowDisk, Size: incoming, Limit: r.most, Full: true}
	}
	return nil
}

func (s *Store) stored(size int64) {
	s.room.mu.Lock()
	s.room.used += size
	s.room.mu.Unlock()
}

// MaxFile is the largest file that is stored.
func (s *Store) MaxFile() int64 { return s.maxFile }

// FileLimit is the cap for one file: the global one, or the network's own when that is lower.
func (s *Store) FileLimit(network int64) int64 {
	if network > 0 && network < s.maxFile {
		return network
	}
	return s.maxFile
}

// CheckSize refuses a file that is known to be too large before anything is downloaded.
func (s *Store) CheckSize(size, limit int64) error {
	if limit <= 0 {
		limit = s.maxFile
	}
	if size > limit {
		return &Refusal{Reason: ReasonTooLarge, Size: size, Limit: limit}
	}
	return nil
}

// CheckRoom refuses a download when it would leave less than the kept free space on the disk, or take
// more than the room for all files. When the free space cannot be read it allows the download.
func (s *Store) CheckRoom(incoming int64) error {
	if err := s.checkQuota(incoming); err != nil {
		return err
	}
	free, ok := s.freeFn(s.dir)
	if !ok {
		return nil
	}
	need := s.minFree
	if incoming > 0 {
		need += uint64(incoming)
	}
	if free < need {
		return &Refusal{Reason: ReasonLowDisk, Size: incoming, Limit: int64(s.minFree)}
	}
	return nil
}

// LimitWriter passes writes on until limit bytes were written, then fails with a Refusal, so
// a download that turns out to be huge stops early instead of filling the disk.
func (s *Store) LimitWriter(w io.Writer, limit int64) io.Writer {
	if limit <= 0 {
		limit = s.maxFile
	}
	return &limited{w: w, left: limit, limit: limit}
}

type limited struct {
	w           io.Writer
	left, limit int64
	written     int64
}

func (l *limited) Write(p []byte) (int, error) {
	if int64(len(p)) > l.left {
		return 0, &Refusal{Reason: ReasonTooLarge, Size: l.written + int64(len(p)), Limit: l.limit}
	}
	n, err := l.w.Write(p)
	l.left -= int64(n)
	l.written += int64(n)
	return n, err
}

// Dir is the folder the media is kept in.
func (s *Store) Dir() string { return s.dir }
