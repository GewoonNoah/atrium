package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

// Somebody who signs in on a new computer expects their chats there. When they are in the cloud, or
// on another always-on Atrium, KeepSource shows them without a visit to the settings. It also stays
// with them: it connects ahead and again, and follows when the one that is shown got a new sign-in.
//
// It never takes the place of a choice of the person, and never hides networks that are connected
// on this computer.

// How often it looks, in steps of Options.SourcePace (a second).
const (
	sourceFirst = 2  // between tries, longer every time
	sourceLast  = 30 // the longest time between tries
	sourceCheck = 5  // whether the connection is still there

	sourceWait = 20 * time.Second // for an answer
	// sourceGone is after how many failures in a row the cloud is asked whether it was turned off.
	sourceGone = 2
)

// KeepSource works until ctx ends. line asks an Atrium something that the app does not show yet.
func (s *Server) KeepSource(ctx context.Context, line move.Line) {
	defer line.Close()
	var login *sync.WebLogin
	var next time.Time
	fails := 0
	pace := s.SourcePace
	if pace <= 0 {
		pace = time.Second
	}
	tick := time.NewTicker(pace) // it also notices a new sign-in
	defer tick.Stop()
	for {
		if now := s.Sync.WebLogin(); now != login {
			login, next, fails = now, time.Time{}, 0
		}
		if login != nil && !time.Now().Before(next) {
			wait := sourceCheck * pace
			if s.keepSource(ctx, line, login, fails) {
				fails = 0
			} else {
				wait = time.Duration(min(sourceFirst<<min(fails, 10), sourceLast)) * pace
				fails++
			}
			next = time.Now().Add(wait)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// keepSource answers whether all is as it should be.
func (s *Server) keepSource(ctx context.Context, line move.Line, login *sync.WebLogin, fails int) bool {
	ctx, cancel := context.WithTimeout(ctx, sourceWait)
	defer cancel()
	shown := s.Sync.Following()
	if shown != nil {
		if s.Source.Reach(ctx) == nil {
			return true
		}
	} else if !s.Sync.FollowOpen() || !s.nothingHere(ctx) {
		return true
	}
	if s.Sync.ShowsKey() {
		return false // the app starts again when this changes, and a recovery key is shown only once
	}
	all, err := s.Source.Sources(ctx)
	if err != nil {
		return false
	}
	to := pickSource(all, shown)
	if to == nil {
		if shown != nil && shown.Name == sync.CloudName && fails >= sourceGone {
			// Turned off from another computer: there is nothing to wait for.
			if c, err := s.Sync.CloudStatus(ctx); err == nil && c.Available && c.State == proto.CloudOff {
				return s.changeSource(login, shown, nil)
			}
		}
		return false
	}
	if shown == nil && !hasAccounts(ctx, line, to.ID) {
		return false // nothing to see there yet; this looks again
	}
	if !s.changeSource(login, shown, to) {
		return false
	}
	line.Close() // the app has a connection of its own now
	return true
}

func (s *Server) changeSource(login *sync.WebLogin, was, to *sync.Follow) bool {
	changed, err := s.Sync.ChangeFollow(login, was, to)
	if err != nil {
		s.Log.Warn().Err(err).Msg("Could not change which chats the app shows")
	}
	if changed {
		s.agentRequests.DeclineAll() // they are about the chats that were on the screen
		s.Hub.Publish(sourceChanged, nil)
	}
	return err == nil
}

// pickSource gives the always-on Atrium to show: the only one there is or, when one was shown that
// is gone, the only one with that name. Their names are sealed with the key of the account, so the
// sync server cannot bring one in. Between several the person has to choose.
func pickSource(all []webaccess.Source, was *sync.Follow) *sync.Follow {
	var found *sync.Follow
	for _, c := range all {
		if !c.AlwaysOn || (was != nil && c.Name != was.Name) {
			continue
		}
		if found != nil || (was != nil && c.ID == was.ID) { // that one is there; it only did not answer
			return nil
		}
		// Nothing is connected here when nobody chose yet. What will be, such as Snapchat, shows as well.
		found = &sync.Follow{ID: c.ID, Name: c.Name, Here: was == nil || was.Here}
	}
	return found
}

func (s *Server) nothingHere(ctx context.Context) bool {
	accounts, err := s.Store.ListAccounts(ctx)
	return err == nil && len(accounts) == 0
}

func hasAccounts(ctx context.Context, line move.Line, host string) bool {
	status, raw, err := line.Call(ctx, host, http.MethodGet, "/v1/accounts", nil, 0)
	var list []json.RawMessage
	return err == nil && status == http.StatusOK && json.Unmarshal(raw, &list) == nil && len(list) > 0
}
