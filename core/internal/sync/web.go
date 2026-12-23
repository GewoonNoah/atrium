package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/IAMichan/atrium/core/internal/infarisauth"
)

// What the browser access (internal/webaccess) needs of the account.

// States of Status.WebState.
const (
	WebConnecting  = "connecting"
	WebOnline      = "online"
	WebUnsupported = "unsupported" // this sync server has no browser version
)

const (
	metaWebAccess = "web_access"
	metaWebMail   = "web_mail"
	metaFollow    = "follow"
)

// WebLogin is the sign-in of this computer, as a copy that does not change.
type WebLogin struct {
	Server, Token, UserID, DeviceID, DeviceName string
	DataKey                                     []byte
}

type webState struct {
	state   string
	clients int
}

func (e *Engine) shareLogin() {
	c := e.creds
	if c == nil {
		e.login.Store(nil)
		return
	}
	e.login.Store(&WebLogin{Server: c.Server, Token: c.Token, UserID: c.UserID, DeviceID: c.DeviceID, DeviceName: c.DeviceName,
		DataKey: append([]byte(nil), c.DataKey...)})
}

// WebLogin is nil while nobody is signed in. A new sign-in or key gives another pointer.
func (e *Engine) WebLogin() *WebLogin { return e.login.Load() }

// WebAccess says whether browsers may connect to this computer. It is off until the person
// turns it on here, and goes off again when they sign out.
func (e *Engine) WebAccess() bool { return e.st.meta(metaWebAccess) == "1" }

func (e *Engine) SetWebAccess(on bool) error {
	v := "0"
	if on {
		v = "1"
	}
	if err := e.st.setMeta(metaWebAccess, v); err != nil {
		return err
	}
	e.webState.Store(nil)
	e.publishStatus()
	return nil
}

// WebMail says whether those browsers may use the mailboxes of this computer as well. It has a switch
// of its own, because who reads somebody's mail can get into most of their other accounts.
func (e *Engine) WebMail() bool { return e.WebAccess() && e.st.meta(metaWebMail) == "1" }

func (e *Engine) SetWebMail(on bool) error {
	v := "0"
	if on {
		v = "1"
	}
	if err := e.st.setMeta(metaWebMail, v); err != nil {
		return err
	}
	e.publishStatus()
	return nil
}

// SetWebState is how the browser access reports how it goes.
func (e *Engine) SetWebState(state string, clients int) {
	next := webState{state, clients}
	if old := e.webState.Swap(&next); old == nil || *old != next {
		e.publishStatus()
	}
}

// Follow is the other Atrium, always-on or a computer, whose chats the app on this computer shows, instead of the
// ones that are connected here.
type Follow struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Following is nil when the app shows the chats of this computer itself.
func (e *Engine) Following() *Follow { return e.follow.Load() }

func (e *Engine) loadFollow() {
	var f Follow
	if json.Unmarshal([]byte(e.st.meta(metaFollow)), &f) == nil && f.ID != "" {
		e.follow.Store(&f)
	} else {
		e.follow.Store(nil)
	}
}

// SetFollow takes nil to go back to this computer.
func (e *Engine) SetFollow(f *Follow) error {
	e.fmu.Lock()
	defer e.fmu.Unlock()
	return e.setFollow(f)
}

func (e *Engine) setFollow(f *Follow) error {
	raw, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if err = e.st.setMeta(metaFollow, string(raw)); err != nil {
		return err
	}
	e.loadFollow()
	e.publishStatus()
	return nil
}

// FollowOpen says whether nobody chose yet which chats the app here shows.
func (e *Engine) FollowOpen() bool { return e.st.meta(metaFollow) == "" }

// ChangeFollow is SetFollow for the program itself: it only does something while the sign-in is
// still login and the choice is still was, so it never takes the place of what the person chose
// meanwhile. With was nil nobody may have chosen yet. With f nil it is open again.
func (e *Engine) ChangeFollow(login *WebLogin, was, f *Follow) (bool, error) {
	e.mu.Lock() // signing in and out hold it, so the choice of one account never ends up at another
	defer e.mu.Unlock()
	e.fmu.Lock()
	defer e.fmu.Unlock()
	if login == nil || e.login.Load() != login || e.follow.Load() != was || (was == nil && !e.FollowOpen()) {
		return false, nil
	}
	if f != nil {
		return true, e.setFollow(f)
	}
	if err := e.st.setMeta(metaFollow, ""); err != nil {
		return false, err
	}
	e.loadFollow()
	e.publishStatus()
	return true, nil
}

// keyShownFor is how long a new recovery key can be on the screen before the app may start again.
const keyShownFor = 30 * time.Minute

// ShowsKey says whether a new recovery key can be on the screen. It is shown once, so the app may
// not start again by itself before the person has saved it.
func (e *Engine) ShowsKey() bool {
	at := e.keyShown.Load()
	return at != 0 && time.Since(time.UnixMilli(at)) < keyShownFor
}

// EndSession signs a session out that this device replaced by a newer one.
func EndSession(ctx context.Context, old *WebLogin) {
	_ = newServer(old.Server, old.Token).do(ctx, "POST", "/v1/logout", nil, nil) // best effort
}

// WebHTTP is a client that stays on the host it was sent to, so a redirect cannot take the
// token of this computer elsewhere.
func WebHTTP() *http.Client { return &http.Client{CheckRedirect: infarisauth.SameHost} }
