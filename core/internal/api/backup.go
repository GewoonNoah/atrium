package api

import (
	"encoding/base64"
	"errors"
	"net/http"
	"path/filepath"
	"time"

	"github.com/IAMichan/atrium/core/internal/backup"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/version"
)

// passwordHeader carries the password of a restore, base64 encoded UTF-8: the body is the file.
const passwordHeader = "X-Backup-Password"

// makeBackup streams an encrypted copy of everything. When it fails halfway the connection is
// cut, so half a file is never taken for a whole one (and restoring it would be refused).
func (s *Server) makeBackup(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Password string `json:"password"`
		Media    bool   `json:"media"`
	}
	if err := decode(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", err.Error())
		return
	}
	if err := backup.CheckPassword(in.Password); err != nil {
		writeError(w, http.StatusBadRequest, "bad_request", sentence(err.Error()))
		return
	}
	if s.DataDir == "" {
		writeError(w, http.StatusUnprocessableEntity, "failed", "Backups are turned off here")
		return
	}
	sources := []backup.Source{s.Store}
	if s.Vault != nil {
		sources = append(sources, s.Vault)
	}
	if b, ok := s.Backend.(backup.Source); ok {
		sources = append(sources, b)
	}
	out := &lateWriter{w: w}
	info := backup.Info{MadeAt: time.Now().UnixMilli(), Version: version.Version, Media: in.Media}
	if err := backup.Write(r.Context(), out, s.DataDir, in.Password, info, sources...); err != nil {
		s.Log.Warn().Err(err).Msg("The backup failed")
		if out.started {
			panic(http.ErrAbortHandler)
		}
		writeError(w, http.StatusUnprocessableEntity, "failed", "The backup could not be made")
	}
}

// lateWriter sends the headers with the first byte, so an error before that is still an answer.
type lateWriter struct {
	w       http.ResponseWriter
	started bool
}

func (l *lateWriter) Write(p []byte) (int, error) {
	if !l.started {
		l.started = true
		l.w.Header().Set("Content-Type", "application/octet-stream")
		l.w.Header().Set("Cache-Control", "no-store")
	}
	return l.w.Write(p)
}

// restoreBackup checks a backup and keeps it ready. It takes effect the next time the core starts.
func (s *Server) restoreBackup(_ http.ResponseWriter, r *http.Request) (any, error) {
	password, err := base64.StdEncoding.DecodeString(r.Header.Get(passwordHeader))
	if err != nil || len(password) == 0 || len(password) > 4096 {
		return nil, badRequest("Type the password of this backup")
	}
	if s.DataDir == "" {
		return nil, badRequest("Backups are turned off here")
	}
	info, err := backup.Stage(r.Context(), r.Body, s.DataDir, string(password), func(path string) error {
		return store.CheckFile(r.Context(), path)
	})
	switch {
	case errors.Is(err, backup.ErrPassword), errors.Is(err, backup.ErrDamaged), errors.Is(err, backup.ErrNotOurs):
		return nil, badRequest(sentence(err.Error()))
	case err != nil:
		return nil, err
	}
	return info, nil
}

// dropRestore forgets a backup that was made ready, for a user who thinks again.
func (s *Server) dropRestore(http.ResponseWriter, *http.Request) (any, error) {
	if s.DataDir == "" {
		return nil, nil
	}
	return nil, backup.Discard(filepath.Clean(s.DataDir))
}
