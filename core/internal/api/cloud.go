package api

import (
	"context"
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/sync"
)

// syncCloud says whether an Atrium in the cloud can be had, and how the one of this account is.
func (s *Server) syncCloud(_ http.ResponseWriter, r *http.Request) (any, error) {
	c, err := s.Sync.CloudStatus(r.Context())
	return c, syncErr(err)
}

// syncSetCloud turns it on or off, or locks and unlocks it. Off removes the chats there, so the app
// asks first.
func (s *Server) syncSetCloud(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		On     *bool `json:"on"`
		Locked *bool `json:"locked"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	ctx := r.Context()
	switch {
	case in.On == nil && in.Locked == nil || in.On != nil && in.Locked != nil:
		return nil, badRequest("Say whether it goes on or off, or is locked or unlocked")
	case in.Locked != nil && *in.Locked:
		if err := s.Sync.CloudLock(ctx); err != nil {
			return nil, syncErr(err)
		}
		return s.syncCloud(w, r)
	case in.Locked != nil:
		if err := s.Sync.CloudUnlock(ctx, true); err != nil {
			return nil, syncErr(err)
		}
		return s.syncCloud(w, r)
	case *in.On:
		if err := s.Sync.CloudOn(ctx); err != nil {
			return nil, syncErr(err)
		}
		return s.syncCloud(w, r)
	}
	was, err := s.Sync.CloudStatus(ctx)
	if err != nil {
		return nil, syncErr(err)
	}
	if err = s.Sync.CloudOff(ctx); err != nil {
		return nil, syncErr(err)
	}
	// An app that showed those chats goes back to its own.
	if f := s.Sync.Following(); f != nil && f.ID == was.DeviceID {
		if err = s.Sync.SetFollow(nil); err != nil {
			return nil, err
		}
		s.agentRequests.DeclineAll()
		s.Hub.Publish(sourceChanged, nil)
	}
	return s.syncCloud(w, r)
}

const (
	cloudTick   = 2 * time.Second  // how soon a new sign-in is noticed
	cloudOften  = 2 * time.Minute  // how long the cloud waits for its key at most, with an app open
	cloudSeldom = 30 * time.Minute // when this server has no cloud
)

// KeepCloud runs until ctx ends. It unlocks the cloud of the person when that started again.
func (s *Server) KeepCloud(ctx context.Context) {
	t := time.NewTicker(cloudTick)
	defer t.Stop()
	var login *sync.WebLogin
	var next time.Time
	for {
		if now := s.Sync.WebLogin(); now != login {
			login, next = now, time.Time{}
		}
		if login != nil && !time.Now().Before(next) {
			next = time.Now().Add(s.keepCloud(ctx))
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// keepCloud looks once, and says when to look again.
func (s *Server) keepCloud(ctx context.Context) time.Duration {
	ctx, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	c, err := s.Sync.KeepCloud(ctx)
	if err != nil {
		s.Log.Debug().Err(err).Msg("Could not look at the cloud")
	} else if !c.Available {
		return cloudSeldom
	}
	return cloudOften
}
