package sync

import (
	"context"
	"errors"

	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Atrium in the cloud (docs/cloud.md): the owner of the sync server can offer an always-on Atrium
// to its accounts. Turning it on gives that service a session and the data key, so whoever runs it
// can read the account and the chats that are connected there. The person is told that first.

// CloudName is what the Atrium in the cloud is called among the computers of the account.
const CloudName = "Atrium in the cloud"

// Cloud is what the app shows about it. Without Available this server does not offer it.
type Cloud struct {
	Available bool `json:"available"`
	proto.CloudStatus
}

var errNoCloud = errors.New("This sync server does not offer Atrium in the cloud")

func cloudErr(err error) error {
	if isOffline(err) {
		return errors.New("Atrium in the cloud cannot be reached right now. Try again in a moment.")
	}
	return err
}

func (e *Engine) cloudService(ctx context.Context, address, token string) (*server, error) {
	_, info, err := e.authInfo(ctx, address)
	if err != nil {
		return nil, err
	}
	if info.Cloud == "" {
		return nil, errNoCloud
	}
	base, err := NormalizeServer(info.Cloud)
	if err != nil {
		return nil, err
	}
	return newServer(base, token), nil
}

// CloudStatus asks how it is.
func (e *Engine) CloudStatus(ctx context.Context) (Cloud, error) {
	l := e.WebLogin()
	if l == nil {
		return Cloud{}, nil
	}
	c, err := e.cloudService(ctx, l.Server, l.Token)
	if errors.Is(err, errNoCloud) {
		return Cloud{}, nil
	}
	out := Cloud{Available: true}
	if err == nil {
		err = cloudErr(c.do(ctx, "GET", "/v1/cloud", nil, &out.CloudStatus))
	}
	return out, err
}

// CloudOn starts it, or lets one that stopped go on with the chats it has.
func (e *Engine) CloudOn(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return err
	}
	cloud, err := e.cloudService(ctx, c.Server, "")
	if err != nil {
		return err
	}
	p, err := e.proof(ctx, proto.CloudAction, nil)
	if err != nil {
		return err
	}
	var sess proto.Session
	if err = e.srv.do(ctx, "POST", "/v1/cloud/session", proto.ProofRequest{Proof: p}, &sess); err != nil {
		return err
	}
	user := c.User
	if c.Email != "" {
		user = c.Email
	}
	cloud.token = sess.Token
	if err = cloud.do(ctx, "PUT", "/v1/cloud", proto.CloudOnRequest{DataKey: c.DataKey, DeviceID: sess.DeviceID, User: user}, nil); err != nil {
		_ = newServer(c.Server, sess.Token).do(context.WithoutCancel(ctx), "POST", "/v1/logout", nil, nil) // nobody uses it
	}
	return cloudErr(err)
}

// CloudOff signs its networks out and removes its chats.
func (e *Engine) CloudOff(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	return e.cloudOff(ctx)
}

func (e *Engine) cloudOff(ctx context.Context) error {
	cloud, err := e.cloudService(ctx, e.creds.Server, e.creds.Token)
	if err != nil {
		return err
	}
	return cloudErr(cloud.do(ctx, "DELETE", "/v1/cloud", proto.CloudOffRequest{DataKey: e.creds.DataKey}, nil))
}

// ErrNotOwner says that a request to the cloud does not come from a device of the account.
var ErrNotOwner = errors.New("That is not the key of this account")

// CheckLogin asks the sync server whose session this is. With a data key it also checks that this is
// the key of that account now.
func CheckLogin(ctx context.Context, server, token string, dataKey []byte) (userID string, err error) {
	var info proto.AccountInfo
	if err = newServer(server, token).do(ctx, "GET", "/v1/account", nil, &info); err != nil {
		return "", err
	}
	if info.UserID == "" || (dataKey != nil && !crypt.VerifyKeyCheck(dataKey, info.KeyCheck)) {
		return "", ErrNotOwner
	}
	return info.UserID, nil
}

// SaveLogin signs the folder of an always-on Atrium in, while nothing runs in it. It returns the
// sign-in it replaces, if any.
func SaveLogin(dir string, c *Credentials) (old *WebLogin, err error) {
	was, err := loadCreds(dir)
	if err != nil && !errors.Is(err, ErrLocked) { // one that cannot be read any more is replaced
		return nil, err
	}
	if was != nil {
		old = &WebLogin{Server: was.Server, Token: was.Token, UserID: was.UserID, DeviceID: was.DeviceID}
	}
	return old, saveCreds(dir, c)
}

// LoginDevice is the device id of the sign-in in a folder, or nothing.
func LoginDevice(dir string) (string, error) {
	c, err := loadCreds(dir)
	if c == nil {
		return "", err
	}
	return c.DeviceID, nil
}
