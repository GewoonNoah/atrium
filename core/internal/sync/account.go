package sync

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/sync/crypt"
	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// MinPassword is the shortest password a new account may have.
const MinPassword = 10

var errBusy = errors.New("sync is not set up on this device")

// kdf is the cost for a new password: the configured one, never below what
// this device pinned for the account.
func (e *Engine) kdf() proto.KDF {
	k := crypt.DefaultKDF()
	if e.KDF != nil {
		k = *e.KDF
	}
	if e.creds != nil {
		k = maxKDF(k, e.creds.KDF)
	}
	return k
}

func maxKDF(a, b proto.KDF) proto.KDF {
	return proto.KDF{Time: max(a.Time, b.Time), MemoryKiB: max(a.MemoryKiB, b.MemoryKiB), Threads: max(a.Threads, b.Threads)}
}

func checkPassword(p string) error {
	if utf8.RuneCountInString(p) < MinPassword {
		return errors.New("Use a password of at least 10 characters")
	}
	return nil
}

// pre asks for the salt and cost of an account and refuses what a server must
// not ask: a cost below our floor, or below what this device saw for the same
// account before. The password is only ever hashed with settings that passed.
func (e *Engine) pre(ctx context.Context, srv *server, user string) (proto.PreloginResponse, error) {
	var out proto.PreloginResponse
	if err := srv.do(ctx, "POST", "/v1/prelogin", proto.PreloginRequest{User: user}, &out); err != nil {
		return out, err
	}
	if err := e.acceptKDF(srv.base, user, out.KDF); err != nil {
		return out, err
	}
	return out, nil
}

func (e *Engine) acceptKDF(base, user string, k proto.KDF) error {
	if !crypt.ValidKDF(k) {
		return errors.New("The server asked for password settings that are too weak or too heavy. Nothing was sent.")
	}
	if c := e.creds; c != nil && c.Server == base && c.User == user && c.KDF.Time > 0 && !crypt.KDFNotWeaker(k, c.KDF) {
		return errors.New("The server asked for weaker password settings than this account had before. Nothing was sent.")
	}
	return nil
}

// SignUp makes a new account and signs this device in. The recovery key is
// returned once; only a version sealed with it is kept anywhere.
func (e *Engine) SignUp(ctx context.Context, serverURL, user, password, invite, deviceName string) (string, error) {
	if err := checkPassword(password); err != nil {
		return "", err
	}
	base, err := NormalizeServer(serverURL)
	if err != nil {
		return "", err
	}
	return e.signUp(ctx, newServer(base, ""), user, "", password, crypt.NewRecoveryKey(), invite, deviceName)
}

// signUp makes the account. email is only kept on this device.
func (e *Engine) signUp(ctx context.Context, srv *server, user, email, password string, rk crypt.RecoveryKey, invite, deviceName string) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	user = crypt.NormalizeUser(user)
	kdf, salt := e.kdf(), crypt.NewSalt()
	cr := crypt.FromPassword(password, salt, kdf)
	dataKey := crypt.NewDataKey()
	var sess proto.Session
	err := srv.do(ctx, "POST", "/v1/signup", proto.SignupRequest{User: user, Invite: invite, Account: proto.Account{
		Salt: salt, KDF: kdf, AuthKey: cr.Auth, WrappedKey: crypt.WrapKey(cr.Wrap, dataKey, user),
		KeyCheck: crypt.KeyCheck(dataKey), ProofKey: crypt.ProofKey(dataKey),
		RecoveryAuth: rk.Auth(), RecoveryBlob: rk.Wrap(dataKey, user)}}, &sess)
	if err != nil {
		return "", err
	}
	e.keyShown.Store(time.Now().UnixMilli())
	if err = e.signedIn(srv.base, user, email, deviceName, sess, dataKey, kdf); err != nil {
		return "", err
	}
	return rk.Format(), nil
}

// SignIn signs this device in with the account password.
func (e *Engine) SignIn(ctx context.Context, serverURL, user, password, deviceName string) error {
	base, err := NormalizeServer(serverURL)
	if err != nil {
		return err
	}
	return e.signIn(ctx, newServer(base, ""), user, "", password, deviceName)
}

func (e *Engine) signIn(ctx context.Context, srv *server, user, email, password, deviceName string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	user = crypt.NormalizeUser(user)
	pre, err := e.pre(ctx, srv, user)
	if err != nil {
		return err
	}
	cr := crypt.FromPassword(password, pre.Salt, pre.KDF)
	var out proto.LoginResponse
	if err = srv.do(ctx, "POST", "/v1/login", proto.LoginRequest{User: user, AuthKey: cr.Auth, Code: stepCode(ctx)}, &out); err != nil {
		return err
	}
	// The server must not change its mind between the two calls: what the
	// password is hashed with is what it said first, and it passed the checks.
	if out.KDF != pre.KDF || !crypt.Equal(out.Salt, pre.Salt) {
		return errors.New("The server gave different password settings than it announced. Nothing was changed.")
	}
	dataKey, err := crypt.UnwrapKey(cr.Wrap, out.WrappedKey, user)
	if err != nil || !crypt.VerifyKeyCheck(dataKey, out.KeyCheck) {
		return errors.New("The key of this account could not be opened. Try again, or use your recovery key.")
	}
	return e.signedIn(srv.base, user, email, deviceName, out.Session, dataKey, pre.KDF)
}

// Relogin asks for the password once, for a device whose session ended.
func (e *Engine) Relogin(ctx context.Context, password string) error {
	c := e.creds
	if c == nil {
		return errBusy
	}
	if c.infaris() {
		return errPasswordless
	}
	old := newServer(c.Server, c.Token)
	if err := e.SignIn(ctx, c.Server, c.User, password, c.DeviceName); err != nil {
		return err
	}
	// The session from before the key changed is of no use any more.
	_ = old.do(ctx, "POST", "/v1/logout", nil, nil)
	return nil
}

func (e *Engine) signedIn(base, user, email, deviceName string, sess proto.Session, dataKey []byte, kdf proto.KDF) error {
	if deviceName == "" {
		deviceName = e.DeviceName
	}
	sameAccount := e.creds != nil && e.creds.UserID == sess.UserID && e.creds.Server == base
	if sameAccount {
		kdf = maxKDF(kdf, e.creds.KDF)
	}
	c := &Credentials{Server: base, User: user, Email: email, UserID: sess.UserID, DeviceID: sess.DeviceID, DeviceName: deviceName,
		Token: sess.Token, DataKey: dataKey, Epoch: sess.Epoch, KDF: kdf}
	if sameAccount { // the cloud may still have to hear of the new key
		c.OldCloudKey = e.creds.OldCloudKey
		if c.OldCloudKey == nil && !crypt.Equal(dataKey, e.creds.DataKey) {
			c.OldCloudKey = crypt.CloudKey(e.creds.DataKey)
		}
	}
	if err := e.keep.save(c); err != nil {
		return err
	}
	if !sameAccount {
		// A different account: nothing of the old one carries over.
		if err := e.st.reset(); err != nil {
			return err
		}
		e.loadFollow()
		e.recs = map[string]*rec{}
		e.foreignMu.Lock()
		e.foreign = map[string]bool{}
		e.foreignMu.Unlock()
		e.setCursor(0, "")
	}
	e.locked.Store(false)
	e.attach(c)
	e.setState(StateOffline, "")
	e.Kick()
	return nil
}

// SignOut ends sync on this device. Networks and messages are never touched
// here; scheduled messages that belong to another device are taken off the list
// because nobody could send them from here any more.
func (e *Engine) SignOut(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.creds == nil {
		return nil
	}
	_ = e.srv.do(ctx, "POST", "/v1/logout", nil, nil) // best effort: offline sign-out must work
	return e.forgetLocked(ctx)
}

func (e *Engine) forgetLocked(ctx context.Context) error {
	e.foreignMu.RLock()
	var ids []string
	for id := range e.foreign {
		ids = append(ids, id)
	}
	e.foreignMu.RUnlock()
	for _, id := range ids {
		_ = e.Store.RemoveScheduled(ctx, id)
	}
	e.keep.forget()
	e.creds, e.srv = nil, nil
	e.shareLogin()
	e.recs = map[string]*rec{}
	e.foreignMu.Lock()
	e.foreign = map[string]bool{}
	e.foreignMu.Unlock()
	e.setCursor(0, "")
	if err := e.st.reset(); err != nil {
		return err
	}
	e.loadFollow()
	e.smu.Lock()
	e.status = Status{State: StateSignedOut}
	e.smu.Unlock()
	e.publishStatus()
	return nil
}

// --- passwords and recovery keys ----------------------------------------------------------

func (e *Engine) signedInOnly() (*Credentials, error) {
	if e.creds == nil {
		return nil, errBusy
	}
	return e.creds, nil
}

// proof signs a fresh challenge of the server for one action and the data of
// that request. It shows that this device has the data key, without sending
// anything that could be used for another request.
func (e *Engine) proof(ctx context.Context, action string, bind []byte) (*proto.Proof, error) {
	srv, c := e.srv, e.creds // Approve is here without the lock, so signing out can take them away
	if srv == nil || c == nil {
		return nil, errBusy
	}
	var ch proto.ChallengeResponse
	if err := srv.do(ctx, "POST", "/v1/challenge", nil, &ch); err != nil {
		return nil, err
	}
	return &proto.Proof{Challenge: ch.ID, Sig: crypt.ProofSign(c.DataKey, ch.Challenge, action, bind)}, nil
}

// passwordAuth is the login key of a password the person typed, checked by the
// server: a mistyped password never becomes the new one.
func (e *Engine) passwordAuth(ctx context.Context, c *Credentials, password string) ([]byte, error) {
	pre, err := e.pre(ctx, e.srv, c.User)
	if err != nil {
		return nil, err
	}
	return crypt.FromPassword(password, pre.Salt, pre.KDF).Auth, nil
}

// ChangePassword sets a new password. The old password is optional on a device
// that is already signed in: a proof of the data key does the same job. With
// rotate, the data key is replaced too and the new recovery key is returned.
func (e *Engine) ChangePassword(ctx context.Context, oldPassword, newPassword string, revokeOthers, rotate bool) (string, error) {
	if err := checkPassword(newPassword); err != nil {
		return "", err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return "", err
	}
	if c.infaris() {
		return "", errPasswordless
	}
	var oldAuth []byte
	if oldPassword != "" {
		if oldAuth, err = e.passwordAuth(ctx, c, oldPassword); err != nil {
			return "", err
		}
	}
	if rotate {
		return e.rekeyLocked(ctx, newPassword, oldAuth, revokeOthers)
	}
	req := proto.SetPasswordRequest{RevokeOthers: revokeOthers, OldAuthKey: oldAuth}
	req.KDF, req.Salt = e.kdf(), crypt.NewSalt()
	cr := crypt.FromPassword(newPassword, req.Salt, req.KDF)
	req.AuthKey, req.WrappedKey = cr.Auth, crypt.WrapKey(cr.Wrap, c.DataKey, c.User)
	if oldAuth == nil {
		if req.Proof, err = e.proof(ctx, "password", req.Bind()); err != nil {
			return "", err
		}
	}
	if err = e.srv.do(ctx, "POST", "/v1/password", req, nil); err != nil {
		return "", err
	}
	c.KDF = maxKDF(c.KDF, req.KDF)
	_ = e.keep.save(c)
	return "", nil
}

// NewRecoveryKey makes a new recovery key. Anyone who still has the old key
// (or a copy of the old sealed key on a server) could open the data of the
// account, so this replaces the data key as well: the password is needed once.
func (e *Engine) NewRecoveryKey(ctx context.Context, password string) (string, error) {
	return e.RotateKey(ctx, password)
}

// RotateKey replaces the data key and the recovery key. Everything stays; every
// record is sealed again. The old keys open nothing that was written after.
func (e *Engine) RotateKey(ctx context.Context, password string) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return "", err
	}
	if c.infaris() {
		return e.rekeyLocked(ctx, "", nil, false) // there is no password: the data key proves it
	}
	if err = checkPassword(password); err != nil {
		return "", err
	}
	auth, err := e.passwordAuth(ctx, c, password)
	if err != nil {
		return "", err
	}
	return e.rekeyLocked(ctx, password, auth, false)
}

// rekeyLocked seals every record again under a new data key and swaps it in
// one step on the server. oldAuth proves the password; with nil, the old data
// key proves it. The new recovery key is returned. An account of Infaris Auth has no
// password: its new recovery key takes that place.
func (e *Engine) rekeyLocked(ctx context.Context, password string, oldAuth []byte, revokeOthers bool) (string, error) {
	c := e.creds
	unreadable := e.unreadable
	var info proto.AccountInfo
	for try := 0; ; try++ {
		// Read everything and send what is waiting, so the swap starts from the whole truth.
		if err := e.round(ctx); err != nil {
			return "", err
		}
		if err := e.srv.do(ctx, "GET", "/v1/account", nil, &info); err != nil {
			return "", err
		}
		if cur, _ := e.cursor(); cur == info.Rev {
			break
		}
		if try >= 2 {
			return "", errors.New("Something keeps changing on another computer. Nothing was changed. Try again.")
		}
	}
	newKey, rk := crypt.NewDataKey(), crypt.NewRecoveryKey()
	if c.infaris() {
		password = rk.Format()
	}
	next := *c
	next.DataKey = newKey
	passwords := e.resealPasswords(&next)
	var items []proto.PushItem
	for id, r := range e.recs {
		if r.Type == typeBackground && r.Base == 0 {
			continue // there was no room for it, and there still is none
		}
		rid := crypt.RecordID(newKey, r.Type, r.Key)
		w := r.wire()
		if f, ok := passwords[id]; ok {
			w.Set(passField, f.V, f.H)
		}
		items = append(items, proto.PushItem{ID: rid, Blob: crypt.SealRecord(newKey, c.UserID, rid, w.Canonical())})
	}
	if len(items) == 0 {
		return "", errors.New("There is nothing to re-key yet")
	}
	sort.Slice(items, func(i, j int) bool { return items[i].ID < items[j].ID })
	id := hex.EncodeToString(crypt.Random(12))
	for i, n := 0, 0; i < len(items); i += n {
		n = batch(items[i:])
		part := items[i : i+n]
		req := proto.RekeyStageRequest{ID: id, Items: part}
		err := e.srv.do(ctx, "POST", "/v1/rekey/stage", req, nil)
		if isCode(err, "staging_busy") && i == 0 {
			// Another computer is replacing the key. Taking that over is the owner's call:
			// the password (or this device's proof) says it is.
			req.OldAuthKey = oldAuth
			if oldAuth == nil {
				if req.Proof, err = e.proof(ctx, "rekey-takeover", proto.TakeoverBind(id)); err != nil {
					return "", err
				}
			}
			err = e.srv.do(ctx, "POST", "/v1/rekey/stage", req, nil)
		}
		if err != nil {
			return "", err
		}
	}
	kdf := e.kdf()
	req := proto.RekeyCommitRequest{ID: id, Count: len(items), StageHash: proto.StageHash(items), AtRev: info.Rev, OldAuthKey: oldAuth, Salt: crypt.NewSalt(), KDF: kdf,
		KeyCheck: crypt.KeyCheck(newKey), ProofKey: crypt.ProofKey(newKey), RecoveryAuth: rk.Auth(),
		RecoveryBlob: rk.Wrap(newKey, c.User), RevokeOthers: revokeOthers}
	cr := crypt.FromPassword(password, req.Salt, kdf)
	req.AuthKey, req.WrappedKey = cr.Auth, crypt.WrapKey(cr.Wrap, newKey, c.User)
	if oldAuth == nil {
		var err error
		if req.Proof, err = e.proof(ctx, "rekey", req.Bind()); err != nil {
			return "", err
		}
	}
	var out struct {
		Rev   int64  `json:"rev"`
		Tag   string `json:"tag"`
		Epoch int64  `json:"epoch"`
	}
	if err := e.srv.do(ctx, "POST", "/v1/rekey/commit", req, &out); err != nil {
		return "", err
	}
	e.keyShown.Store(time.Now().UnixMilli())
	next.Epoch, next.KDF = out.Epoch, maxKDF(c.KDF, kdf)
	if next.OldCloudKey == nil {
		next.OldCloudKey = crypt.CloudKey(c.DataKey)
	}
	if err := e.keep.save(&next); err != nil {
		return "", err
	}
	e.creds = &next
	e.shareLogin()
	cctx, stop := context.WithTimeout(ctx, 10*time.Second)
	_ = e.cloudNewKey(cctx) // KeepCloud tries again
	stop()
	// The server has a new history: read it from the start, once.
	for id, r := range e.recs {
		r.Base = 0
		if f, ok := passwords[id]; ok {
			r.Fields[passField] = f
		}
	}
	_ = e.st.saveRecs(recList(e.recs))
	e.setCursor(0, "")
	e.setHighRev(out.Rev)
	_ = e.st.setMeta("rekey_due", "")
	if left := e.unreadable - unreadable; left > 0 {
		e.raise(WarnUnreadableLeft, fmt.Sprintf("%d records of this account could not be opened on this computer and were left out of the new key. Nothing readable was lost.", left))
	}
	e.smu.Lock()
	e.status.RecoveryConfirmed = false
	e.status.RekeyAdvised = false
	e.smu.Unlock()
	e.Kick()
	return rk.Format(), nil
}

func recList(m map[string]*rec) []*rec {
	out := make([]*rec, 0, len(m))
	for _, r := range m {
		out = append(out, r)
	}
	return out
}

// ConfirmRecoveryKey records that the person saved the key.
func (e *Engine) ConfirmRecoveryKey(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	proof, err := e.proof(ctx, "recovery-confirm", nil)
	if err != nil {
		return err
	}
	if err = e.srv.do(ctx, "POST", "/v1/recovery/confirm", proto.ProofRequest{Proof: proof}, nil); err != nil {
		return err
	}
	e.smu.Lock()
	e.status.RecoveryConfirmed = true
	e.smu.Unlock()
	e.keyShown.Store(0)
	e.publishStatus()
	return nil
}

// RecoverWithKey sets a new password with the recovery key. It returns a new
// recovery key: a used key is never valid twice.
func (e *Engine) RecoverWithKey(ctx context.Context, serverURL, user, recoveryKey, newPassword, deviceName string) (string, error) {
	if err := checkPassword(newPassword); err != nil {
		return "", err
	}
	rk, err := crypt.ParseRecoveryKey(recoveryKey)
	if err != nil {
		return "", errors.New("That recovery key has a typo. Check it against the one you saved.")
	}
	base, err := NormalizeServer(serverURL)
	if err != nil {
		return "", err
	}
	user = crypt.NormalizeUser(user)
	srv := newServer(base, "")
	var blob proto.RecoverBlobResponse
	if err = srv.do(ctx, "POST", "/v1/recover/blob", proto.RecoverBlobRequest{User: user, RecoveryAuth: rk.Auth()}, &blob); err != nil {
		return "", err
	}
	dataKey, err := rk.Unwrap(blob.RecoveryBlob, user)
	if err != nil || !crypt.VerifyKeyCheck(dataKey, blob.KeyCheck) {
		return "", errors.New("That recovery key could not open this account")
	}
	next := crypt.NewRecoveryKey()
	req := proto.RecoverResetRequest{User: user, RecoveryAuth: rk.Auth(), NewKDF: e.kdf(), NewSalt: crypt.NewSalt(),
		NewRecAuth: next.Auth(), NewRecBlob: next.Wrap(dataKey, user), Code: stepCode(ctx)}
	cr := crypt.FromPassword(newPassword, req.NewSalt, req.NewKDF)
	req.NewAuthKey, req.NewWrapped = cr.Auth, crypt.WrapKey(cr.Wrap, dataKey, user)
	var out proto.RecoverResetResponse
	if err = srv.do(ctx, "POST", "/v1/recover/reset", req, &out); err != nil {
		return "", err
	}
	e.keyShown.Store(time.Now().UnixMilli())
	if out.Token != "" { // the code of the second step is used up
		e.mu.Lock()
		err = e.signedIn(base, user, "", deviceName, out.Session, dataKey, req.NewKDF)
		e.mu.Unlock()
	} else {
		err = e.SignIn(ctx, base, user, newPassword, deviceName)
	}
	if err != nil {
		return "", err
	}
	return next.Format(), nil
}

// RequestStartOver and ConfirmStartOver are the last resort when the password,
// the recovery key and every device are gone. They clear the encrypted data on the
// server only; networks and messages on any device stay as they are.
func (e *Engine) RequestStartOver(ctx context.Context, serverURL, user string) (waitMs int64, err error) {
	srv, user, _, err := e.asker(serverURL, user)
	if err != nil {
		return 0, err
	}
	var out struct {
		WaitMs int64 `json:"wait_ms"`
	}
	err = srv.do(ctx, "POST", "/v1/reset/request", proto.ResetRequest{User: user}, &out)
	return out.WaitMs, err
}

func (e *Engine) ConfirmStartOver(ctx context.Context, serverURL, user string) error {
	srv, user, _, err := e.asker(serverURL, user)
	if err != nil {
		return err
	}
	return srv.do(ctx, "POST", "/v1/reset/confirm", proto.ResetRequest{User: user}, nil)
}

// DeleteAccount removes the account and all its encrypted data from the server.
// Network accounts and messages on this computer are not touched.
func (e *Engine) DeleteAccount(ctx context.Context) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	// The chats in the cloud go first: once the account is gone nobody can ask for that any more.
	// Without an answer it stops by itself and removes them later.
	cctx, stop := context.WithTimeout(ctx, 15*time.Second)
	_ = e.cloudOff(cctx)
	stop()
	req := proto.DeleteAccountRequest{}
	p, err := e.proof(ctx, "delete", req.Bind())
	if err != nil {
		return err
	}
	req.Proof = p
	if err = e.srv.do(ctx, "POST", "/v1/account/delete", req, nil); err != nil {
		return err
	}
	return e.forgetLocked(ctx)
}

// --- devices -----------------------------------------------------------------------------

type DeviceInfo struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	OS       string `json:"os,omitempty"`
	Created  int64  `json:"created"`
	LastSeen int64  `json:"last_seen"`
	Current  bool   `json:"current"`
}

func (e *Engine) Devices(ctx context.Context) ([]DeviceInfo, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return nil, err
	}
	var list []proto.Device
	if err := e.srv.do(ctx, "GET", "/v1/devices", nil, &list); err != nil {
		return nil, err
	}
	out := []DeviceInfo{}
	for _, d := range list {
		di := DeviceInfo{ID: d.ID, Created: d.Created, LastSeen: d.LastSeen, Current: d.Current, Name: "Another computer"}
		if r := e.recs["dev|"+d.ID]; r != nil {
			if live, ok := r.wire().Live(); ok {
				if n := str(live["name"]); n != "" {
					di.Name = n
				}
				di.OS = str(live["os"])
			}
		}
		out = append(out, di)
	}
	return out, nil
}

// Passkeys are those that open the account in a browser.
func (e *Engine) Passkeys(ctx context.Context) ([]proto.Passkey, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return nil, err
	}
	list := []proto.Passkey{}
	err := e.srv.do(ctx, "GET", "/v1/passkeys", nil, &list)
	var ae *APIError
	if errors.As(err, &ae) && ae.Status == http.StatusNotFound {
		return list, nil // a server from before there were passkeys
	}
	return list, err
}

// RemovePasskey makes one useless. Browsers that signed in with it stay signed in.
func (e *Engine) RemovePasskey(ctx context.Context, id string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if _, err := e.signedInOnly(); err != nil {
		return err
	}
	p, err := e.proof(ctx, "passkey-remove", proto.RevokeBind(id))
	if err != nil {
		return err
	}
	return e.srv.do(ctx, "DELETE", "/v1/passkeys/"+url.PathEscape(id), proto.ProofRequest{Proof: p}, nil)
}

// RevokeDevice signs one device out. A device that was signed in has seen the
// data key, so with the password the key is replaced too (returns the new
// recovery key). Without it the device is revoked and a re-key is advised.
func (e *Engine) RevokeDevice(ctx context.Context, id, password string) (string, error) {
	return e.revoke(ctx, id, password, password != "")
}

// RevokeDeviceAndKey is RevokeDevice that always replaces the key. An account with a
// password needs it for that.
func (e *Engine) RevokeDeviceAndKey(ctx context.Context, id, password string) (string, error) {
	if c := e.creds; c != nil && !c.infaris() {
		if err := checkPassword(password); err != nil {
			return "", err
		}
	}
	return e.revoke(ctx, id, password, true)
}

func (e *Engine) revoke(ctx context.Context, id, password string, rekey bool) (string, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	c, err := e.signedInOnly()
	if err != nil {
		return "", err
	}
	var auth []byte
	if password != "" {
		if auth, err = e.passwordAuth(ctx, c, password); err != nil {
			return "", err
		}
	}
	req := proto.RevokeDeviceRequest{OldAuthKey: auth}
	if auth == nil {
		if req.Proof, err = e.proof(ctx, "revoke", proto.RevokeBind(id)); err != nil {
			return "", err
		}
	}
	if err = e.srv.do(ctx, "DELETE", "/v1/devices/"+url.PathEscape(id), req, nil); err != nil {
		return "", err
	}
	if !rekey {
		_ = e.st.setMeta("rekey_due", "1")
		e.smu.Lock()
		e.status.RekeyAdvised = true
		e.smu.Unlock()
		e.publishStatus()
		return "", nil
	}
	return e.rekeyLocked(ctx, password, auth, false)
}

// --- approving a new device ----------------------------------------------------------------

// maxCodeTries is how many wrong codes an approval takes before it is cancelled.
const maxCodeTries = 3

type pairing struct {
	id, secret string
	key        *crypt.PairKey
	nonce      []byte
	srv        *server
	sess       *crypt.PairSession
	user       string
	email      string
	label      string
	old        *crypt.PairOld // the approving side: pins what the new device committed to
	tries      int
	// ready is the sign-in that came in, on the new device, while the person did not confirm it yet.
	ready *readySignIn
}

type readySignIn struct {
	session proto.Session
	dataKey []byte
	kdf     proto.KDF
}

// PairStatus is what the new device shows while it waits.
type PairStatus struct {
	State string `json:"state"` // waiting, compare, confirm, denied
	Code  string `json:"code,omitempty"`
}

// PairStart is the new device asking to be approved. The label is generic
// ("Windows computer"), because the server sees it.
func (e *Engine) PairStart(ctx context.Context, serverURL, user, label string) error {
	srv, user, email, err := e.asker(serverURL, user)
	if err != nil {
		return err
	}
	p := &pairing{key: crypt.NewPairKey(), nonce: crypt.Random(16), srv: srv, user: user, email: email, label: label}
	var out proto.PairStartResponse
	if err = p.srv.do(ctx, "POST", "/v1/pair/start", proto.PairStartRequest{User: user, Label: label,
		Commit: crypt.PairCommit(p.key.Public(), p.nonce)}, &out); err != nil {
		return err
	}
	p.id, p.secret = out.ID, out.Secret
	e.pairMu.Lock()
	e.pairings["new"] = p
	e.pairMu.Unlock()
	return nil
}

func (e *Engine) PairStatus(ctx context.Context) (PairStatus, error) {
	e.pairMu.Lock()
	p := e.pairings["new"]
	e.pairMu.Unlock()
	if p == nil {
		return PairStatus{State: "denied"}, nil
	}
	if e.readyPair(p) != nil {
		return PairStatus{State: "confirm", Code: p.sess.Code()}, nil
	}
	var st proto.PairState
	err := p.srv.do(ctx, "GET", "/v1/pair/"+p.id, nil, &st, "X-Pair-Secret", p.secret)
	if err != nil {
		var ae *APIError
		if errors.As(err, &ae) && ae.Status == 404 {
			e.dropPairing("new")
			return PairStatus{State: "denied"}, nil
		}
		return PairStatus{}, err
	}
	switch st.State {
	case "waiting":
		return PairStatus{State: "waiting"}, nil
	case "offered", "revealed", "minted":
		if p.sess == nil {
			if p.sess, err = p.key.Session(st.OfferKey, p.key.Public(), st.OfferKey, p.nonce); err != nil {
				return PairStatus{}, err
			}
		}
		if st.State == "offered" {
			// Only now, after the other device has shown its key, ours is revealed. When the
			// answer to this got lost the state tells, and it is not sent again.
			if err = p.srv.do(ctx, "POST", "/v1/pair/"+p.id+"/reveal", proto.PairRevealRequest{PublicKey: p.key.Public(), Nonce: p.nonce},
				nil, "X-Pair-Secret", p.secret); err != nil {
				return PairStatus{}, err
			}
		}
		return PairStatus{State: "compare", Code: p.sess.Code()}, nil
	case "approved":
		if p.sess == nil {
			return PairStatus{State: "denied"}, nil
		}
		plain, err := p.sess.Open(st.Sealed)
		var pl proto.PairPayload
		if err != nil || json.Unmarshal(plain, &pl) != nil || len(pl.DataKey) != 32 || pl.Token == "" || pl.UserID == "" {
			e.dropPairing("new")
			return PairStatus{State: "denied"}, nil
		}
		if !crypt.ValidKDF(pl.KDF) {
			pl.KDF = proto.KDF{}
		}
		cs := newServer(p.srv.base, pl.Token)
		var info proto.AccountInfo
		if err = cs.do(ctx, "GET", "/v1/account", nil, &info); err != nil {
			return PairStatus{}, err
		}
		if !crypt.VerifyKeyCheck(pl.DataKey, info.KeyCheck) || info.UserID != pl.UserID {
			e.dropPairing("new")
			return PairStatus{State: "denied"}, errors.New("The key from the other computer did not match this account")
		}
		e.pairMu.Lock()
		p.ready = &readySignIn{proto.Session{Token: pl.Token, DeviceID: pl.DeviceID, UserID: pl.UserID, Epoch: pl.Epoch}, pl.DataKey, pl.KDF}
		e.pairMu.Unlock()
		return PairStatus{State: "confirm", Code: p.sess.Code()}, nil
	}
	return PairStatus{State: "denied"}, nil
}

func (e *Engine) readyPair(p *pairing) *readySignIn {
	e.pairMu.Lock()
	defer e.pairMu.Unlock()
	return p.ready
}

// PairConfirm ends the approval on the new device. The code shows the approving device that it talks to
// this one, but nothing shows this one that the answer came from that device: a server that lies could
// have made it, with a key of its own that it can read everything with. Only the person knows whether
// the other device took the code, so nothing is kept before they say so.
func (e *Engine) PairConfirm(ctx context.Context, yes bool) error {
	e.pairMu.Lock()
	p := e.pairings["new"]
	if p == nil || p.ready == nil {
		e.pairMu.Unlock()
		return errors.New("There is no approval to confirm. Ask the other computer again") //nolint:revive,staticcheck // a sentence for people
	}
	delete(e.pairings, "new") // once, also after a double click
	e.pairMu.Unlock()
	if !yes {
		_ = newServer(p.srv.base, p.ready.session.Token).do(ctx, "POST", "/v1/logout", nil, nil) // best effort
		return nil
	}
	e.mu.Lock()
	err := e.signedIn(p.srv.base, p.user, p.email, "", p.ready.session, p.ready.dataKey, p.ready.kdf)
	e.mu.Unlock()
	if err != nil {
		return err
	}
	e.dropIdentity()
	return nil
}

func (e *Engine) dropPairing(id string) {
	e.pairMu.Lock()
	delete(e.pairings, id)
	e.pairMu.Unlock()
}

// Approval is a request of a new device, as the existing device shows it. The
// code is on the screen of the new device: the person types it here, so that
// approving needs the person to have looked at both screens.
type Approval struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	Ready bool   `json:"ready"` // the new device showed its code: it can be typed
	// Elsewhere: another device of this account took the request (or this one did, before it
	// restarted). Only the device that took it can approve; every device can deny.
	Elsewhere bool `json:"elsewhere,omitempty"`
}

// Approvals lists the devices waiting to be approved, and takes all of them.
func (e *Engine) Approvals(ctx context.Context) ([]Approval, error) {
	return e.approvals(ctx, func(string) bool { return true })
}

// PendingApprovals lists the devices waiting to be approved. It only takes the request with the
// ID take, because one device can take a request: the one the person is sitting at.
func (e *Engine) PendingApprovals(ctx context.Context, take string) ([]Approval, error) {
	return e.approvals(ctx, func(id string) bool { return id == take })
}

func (e *Engine) approvals(ctx context.Context, take func(id string) bool) ([]Approval, error) {
	e.approveMu.Lock() // two windows asking at once must not both offer a key
	defer e.approveMu.Unlock()
	srv := e.srv
	if srv == nil {
		return []Approval{}, nil
	}
	var list []proto.PairState
	if err := srv.do(ctx, "GET", "/v1/pair", nil, &list); err != nil {
		return nil, err
	}
	out := []Approval{}
	for _, st := range list {
		e.pairMu.Lock()
		p := e.pairings[st.ID]
		e.pairMu.Unlock()
		switch {
		case st.State == "waiting":
			if len(st.Commit) != 32 {
				continue
			}
			if !take(st.ID) {
				out = append(out, Approval{ID: st.ID, Label: st.Label})
				continue
			}
			// The commitment is pinned now, before our key is known to anybody:
			// whatever the server shows later, only this one can be opened.
			p = &pairing{id: st.ID, old: crypt.NewPairOld(st.Commit)}
			if err := srv.do(ctx, "POST", "/v1/pair/"+st.ID+"/offer", proto.PairOfferRequest{PublicKey: p.old.Public()}, nil); err != nil {
				continue
			}
			e.pairMu.Lock()
			e.pairings[st.ID] = p
			e.pairMu.Unlock()
			out = append(out, Approval{ID: st.ID, Label: st.Label})
		case p == nil || p.old == nil:
			out = append(out, Approval{ID: st.ID, Label: st.Label, Elsewhere: true})
		case st.State == "offered":
			out = append(out, Approval{ID: st.ID, Label: st.Label})
		case st.State == "revealed":
			if p.sess == nil {
				sess, err := p.old.Reveal(st.NewKey, st.Nonce)
				if err != nil {
					// The key shown does not belong to the commitment: somebody is
					// in the way. Cancel it.
					e.dropPairing(st.ID)
					_ = srv.do(ctx, "POST", "/v1/pair/"+st.ID+"/deny", nil, nil)
					continue
				}
				p.sess = sess
			}
			out = append(out, Approval{ID: st.ID, Label: st.Label, Ready: true})
		}
	}
	return out, nil
}

// ErrWrongCode is returned when the code typed does not match.
var ErrWrongCode = &APIError{Status: 422, Code: "wrong_code", Message: "That code does not match the one on the new computer"}

// Approve sends this account's key to the new device, sealed so that only it can
// open it, once the person has typed the code the new device shows. A wrong
// code three times cancels the request.
func (e *Engine) Approve(ctx context.Context, id, typed string) error {
	e.approveMu.Lock() // codes that are tried at the same moment count one by one
	defer e.approveMu.Unlock()
	e.pairMu.Lock()
	p := e.pairings[id]
	e.pairMu.Unlock()
	srv, c := e.srv, e.creds
	if srv == nil || c == nil || p == nil || p.sess == nil {
		return errors.New("This request is not ready yet")
	}
	if !p.sess.CodeMatches(typed) {
		p.tries++
		if p.tries >= maxCodeTries {
			e.dropPairing(id)
			_ = srv.do(ctx, "POST", "/v1/pair/"+id+"/deny", nil, nil)
			return &APIError{Status: 422, Code: "too_many_codes", Message: "That was the third wrong code. The request was cancelled; the new computer can ask again."}
		}
		return ErrWrongCode
	}
	var minted proto.PairApproveResponse
	proof, err := e.proof(ctx, "pair-approve", proto.PairApproveBind(id))
	if err != nil {
		return err
	}
	if err = srv.do(ctx, "POST", "/v1/pair/"+id+"/approve", proto.ProofRequest{Proof: proof}, &minted); err != nil {
		return err
	}
	payload, _ := json.Marshal(proto.PairPayload{DataKey: c.DataKey, Token: minted.Token, DeviceID: minted.DeviceID,
		UserID: minted.UserID, Epoch: minted.Epoch, KDF: c.KDF})
	if err = srv.do(ctx, "POST", "/v1/pair/"+id+"/deliver", proto.PairApproveRequest{Sealed: p.sess.Seal(payload)}, nil); err != nil {
		return err
	}
	e.dropPairing(id)
	return nil
}

func (e *Engine) Deny(ctx context.Context, id string) error {
	e.dropPairing(id)
	srv := e.srv
	if srv == nil {
		return errBusy
	}
	return srv.do(ctx, "POST", "/v1/pair/"+id+"/deny", nil, nil)
}

// --- settings document and options ------------------------------------------------------------

// Settings returns the settings document of this device.
func (e *Engine) Settings() (map[string]json.RawMessage, error) { return e.st.settings() }

// PutSettings changes keys of the settings document; a null value removes a key.
// Keys that look like secrets are refused: API keys never sync.
func (e *Engine) PutSettings(changes map[string]json.RawMessage) error {
	for k, v := range changes {
		if !settingAllowed(k, v) {
			return errors.New("That setting cannot be synced")
		}
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	for k, v := range changes {
		if string(v) == "null" {
			v = nil
		}
		if err := e.st.putSetting(k, v); err != nil {
			return err
		}
	}
	e.Kick()
	return nil
}

// SetDeviceSettings says whether device-specific settings (text size, hotkeys,
// and so on) are synced too.
func (e *Engine) SetDeviceSettings(on bool) error {
	v := "0"
	if on {
		v = "1"
	}
	return e.st.setMeta("device_settings", v)
}

func (e *Engine) SetConnectSkipped(on bool) {
	v := "0"
	if on {
		v = "1"
	}
	_ = e.st.setMeta("connect_skipped", v)
	e.smu.Lock()
	e.status.ConnectSkipped = on
	e.smu.Unlock()
	e.publishStatus()
}

// --- networks of the account --------------------------------------------------------------

func (e *Engine) networkEntries(ctx context.Context) (all, here []NetworkEntry) {
	all, here = []NetworkEntry{}, []NetworkEntry{}
	local, _ := e.Store.ListAccounts(ctx)
	have := map[string]bool{}
	haveHandle := map[string]bool{}
	for _, a := range local {
		have[a.Network+"|"+a.ID] = true
		haveHandle[a.Network+"|"+a.Handle] = a.Handle != ""
	}
	names := map[string]string{}
	for _, r := range e.recs {
		if r.Type == "dev" {
			if live, ok := r.wire().Live(); ok {
				names[r.Key] = str(live["name"])
			}
		}
	}
	for _, r := range e.recs {
		if r.Type != "net" {
			continue
		}
		live, ok := r.wire().Live()
		if !ok {
			continue
		}
		en := NetworkEntry{Key: r.Key, Network: str(live["net"]), Name: str(live["name"]), Handle: str(live["handle"]), Devices: []string{}}
		if _, id, ok := strings.Cut(r.Key, "|"); ok {
			en.AccountID = id
		}
		for n, v := range live {
			if d, ok := strings.CutPrefix(n, "dev:"); ok && flag(v) {
				name := names[d]
				if name == "" {
					name = "Another computer"
				}
				if d == e.device() {
					name = "This computer"
				}
				en.Devices = append(en.Devices, name)
			}
		}
		if len(en.Devices) == 0 {
			continue
		}
		sort.Strings(en.Devices)
		en.Here = have[r.Key] || (en.Handle != "" && haveHandle[en.Network+"|"+en.Handle])
		all = append(all, en)
		if !en.Here {
			here = append(here, en)
		}
	}
	less := func(l []NetworkEntry) {
		sort.Slice(l, func(i, j int) bool { return l[i].Network+l[i].Name < l[j].Network+l[j].Name })
	}
	less(all)
	less(here)
	return all, here
}

var _ = model.Label{}

// ChatKeys maps the local id of each chat to the name it has on every computer.
// The app uses it to sync things it keeps per conversation (drafts, choices).
func (e *Engine) ChatKeys(ctx context.Context) (map[string]string, error) {
	m, err := e.chatMap(ctx)
	if err != nil {
		return nil, err
	}
	return m.byID, nil
}
