package sync

import (
	"context"
	"errors"
	"os"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// Atrium in the cloud (docs/cloud.md): the owner of the sync server can offer an always-on Atrium
// to its accounts. Turning it on gives that service a session and the data key, which it works with
// in memory. What it stores is sealed with a key that only opens with one that the devices of the
// account have, so after a restart it waits for one of them (KeepCloud).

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
	user, old := c.User, c.OldCloudKey
	if c.Email != "" {
		user = c.Email
	}
	// Only here, where the person asked for it, does the data key go to that service.
	cloud.token = sess.Token
	if err = cloud.do(ctx, "PUT", "/v1/cloud", proto.CloudOnRequest{DataKey: c.DataKey, DeviceID: sess.DeviceID, User: user, OldKey: old}, nil); err != nil {
		_ = newServer(c.Server, sess.Token).do(context.WithoutCancel(ctx), "POST", "/v1/logout", nil, nil) // nobody uses it
		return cloudErr(err)
	}
	return e.forgetOldCloudKey()
}

// CloudLock makes the service forget the key. Its chats stay there, sealed, and nothing comes in
// until the person unlocks it.
func (e *Engine) CloudLock(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return err
	}
	cloud, err := e.cloudService(ctx, c.Server, c.Token)
	if err != nil {
		return err
	}
	p, err := e.proof(ctx, proto.CloudAction, nil)
	if err != nil {
		return err
	}
	return cloudErr(cloud.do(ctx, "POST", "/v1/cloud/lock", proto.CloudLockRequest{Proof: p}, nil))
}

// CloudUnlock gives the key back. asked is false when the person did not do it themselves.
func (e *Engine) CloudUnlock(ctx context.Context, asked bool) error {
	l := e.WebLogin()
	if l == nil {
		return errBusy
	}
	cloud, err := e.cloudService(ctx, l.Server, l.Token)
	if err != nil {
		return err
	}
	return cloudErr(cloud.do(ctx, "POST", "/v1/cloud/unlock", proto.CloudUnlockRequest{Key: crypt.CloudKey(l.DataKey), Asked: asked}, nil))
}

// KeepCloud looks how the cloud is, and does what needs no person: it unlocks one that started
// again, and tells it of a new key. The address of the service comes from the sync server, so
// nothing is sent here that opens the account.
func (e *Engine) KeepCloud(ctx context.Context) (Cloud, error) {
	e.mu.Lock()
	err := e.cloudNewKey(ctx)
	e.mu.Unlock()
	if err != nil {
		return Cloud{Available: true}, err
	}
	c, err := e.CloudStatus(ctx)
	if err != nil || c.State != proto.CloudLocked || c.Paused {
		return c, err
	}
	if err = e.CloudUnlock(ctx, false); err != nil {
		return c, err
	}
	return e.CloudStatus(ctx)
}

func (e *Engine) cloudNewKey(ctx context.Context) error {
	if e.creds == nil || e.creds.OldCloudKey == nil {
		return nil
	}
	cloud, err := e.cloudService(ctx, e.creds.Server, e.creds.Token)
	if err == nil {
		err = cloud.do(ctx, "POST", "/v1/cloud/key", proto.CloudKeyRequest{Old: e.creds.OldCloudKey, New: crypt.CloudKey(e.creds.DataKey)}, nil)
	}
	switch {
	case errors.Is(err, errNoCloud):
		return nil // it may be back later, and then it needs the old one
	case err != nil:
		return cloudErr(err)
	}
	return e.forgetOldCloudKey()
}

func (e *Engine) forgetOldCloudKey() error {
	if e.creds.OldCloudKey == nil {
		return nil
	}
	next := *e.creds
	next.OldCloudKey = nil
	if err := e.keep.save(&next); err != nil {
		return err
	}
	e.creds = &next
	return nil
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

// cloudOff shows with a proof that this device has the data key. The key itself must not go along:
// the address of the service comes from the sync server, and deleting an account comes here too
// when the cloud was never on.
func (e *Engine) cloudOff(ctx context.Context) error {
	cloud, err := e.cloudService(ctx, e.creds.Server, e.creds.Token)
	if err != nil {
		return err
	}
	p, err := e.proof(ctx, proto.CloudAction, nil)
	if err != nil {
		return err
	}
	return cloudErr(cloud.do(ctx, "DELETE", "/v1/cloud", proto.CloudOffRequest{Proof: p, Key: crypt.CloudKey(e.creds.DataKey)}, nil))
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

// CheckProof is CheckLogin for a device that shows with a proof that it has the data key. The sync
// server checks it: only a good one gives a session for the cloud. That session is ended here.
func CheckProof(ctx context.Context, server, token string, p *proto.Proof) (userID string, err error) {
	var sess proto.Session
	if err = newServer(server, token).do(ctx, "POST", "/v1/cloud/session", proto.ProofRequest{Proof: p}, &sess); err != nil {
		if isCode(err, "forbidden") {
			return "", ErrNotOwner
		}
		return "", err
	}
	_ = newServer(server, sess.Token).do(context.WithoutCancel(ctx), "POST", "/v1/logout", nil, nil) // nobody uses it
	if sess.UserID == "" {
		return "", ErrNotOwner
	}
	return sess.UserID, nil
}

// SaveLogin signs the folder of an always-on Atrium in, while nothing runs in it. It returns the
// sign-in it replaces, if any.
func SaveLogin(dir string, c *Credentials, v *atrest.Vault) (old *WebLogin, err error) {
	k := &keeper{dir: dir, vault: v}
	was, err := k.load()
	if err != nil && !errors.Is(err, ErrLocked) { // one that cannot be read any more is replaced
		return nil, err
	}
	if was != nil {
		old = &WebLogin{Server: was.Server, Token: was.Token, UserID: was.UserID, DeviceID: was.DeviceID}
	}
	return old, k.save(c)
}

// SealLogin seals the sign-in in a folder that was kept as it is until now.
func SealLogin(dir string, v *atrest.Vault) error {
	b, err := os.ReadFile(credPath(dir))
	if errors.Is(err, os.ErrNotExist) || err == nil && atrest.IsSealed(b) {
		return nil
	}
	k := &keeper{dir: dir, vault: v}
	c, err := k.load()
	if err != nil {
		return err
	}
	if c == nil {
		return os.Remove(credPath(dir)) // damaged: it is of no use, and may still have the key in it
	}
	return k.save(c)
}

// PlainLogin is the sign-in in a folder that is not sealed yet, or nil.
func PlainLogin(dir string) (*Credentials, error) {
	if b, err := os.ReadFile(credPath(dir)); err == nil && atrest.IsSealed(b) {
		return nil, nil
	}
	return loadCreds(dir)
}
