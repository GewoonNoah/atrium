package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/sync"
)

// syncRoutes registers the account and sync API. Passwords only travel on
// this loopback connection; the core never stores one.
func (s *Server) syncRoutes(route func(string, handlerFunc)) {
	if s.Sync == nil {
		return
	}
	route("GET /v1/sync/status", s.syncStatus)
	route("POST /v1/sync/now", s.syncNow)
	route("POST /v1/sync/warning/accept", s.syncAcceptWarning)
	route("GET /v1/sync/method", s.syncMethod)
	route("POST /v1/sync/email/start", s.syncEmailStart)
	route("POST /v1/sync/email/verify", s.syncEmailVerify)
	route("POST /v1/sync/email/create", s.syncEmailCreate)
	route("POST /v1/sync/email/unlock", s.syncEmailUnlock)
	route("POST /v1/sync/signup", s.syncSignUp)
	route("POST /v1/sync/signin", s.syncSignIn)
	route("POST /v1/sync/relogin", s.syncRelogin)
	route("POST /v1/sync/signout", s.syncSignOut)
	route("POST /v1/sync/recover", s.syncRecover)
	route("POST /v1/sync/start-over/request", s.syncStartOverRequest)
	route("POST /v1/sync/start-over/confirm", s.syncStartOverConfirm)
	route("POST /v1/sync/password", s.syncPassword)
	route("POST /v1/sync/recovery-key", s.syncNewRecoveryKey)
	route("POST /v1/sync/recovery-key/confirm", s.syncConfirmRecoveryKey)
	route("DELETE /v1/sync/account", s.syncDeleteAccount)
	route("GET /v1/sync/devices", s.syncDevices)
	route("DELETE /v1/sync/devices/{id}", s.syncRevokeDevice)
	route("POST /v1/sync/devices/{id}/revoke", s.syncRevokeDeviceKey)
	route("GET /v1/sync/passkeys", s.syncPasskeys)
	route("DELETE /v1/sync/passkeys/{id}", s.syncRemovePasskey)
	route("GET /v1/sync/two-step", s.syncTwoStep)
	route("POST /v1/sync/two-step/secret", s.syncTwoStepSecret)
	route("POST /v1/sync/two-step", s.syncTwoStepOn)
	route("POST /v1/sync/two-step/codes", s.syncTwoStepCodes)
	route("DELETE /v1/sync/two-step", s.syncTwoStepOff)
	route("POST /v1/sync/rekey", s.syncRekey)
	route("POST /v1/sync/pair", s.syncPairStart)
	route("GET /v1/sync/pair", s.syncPairStatus)
	route("POST /v1/sync/pair/confirm", s.syncPairConfirm)
	route("GET /v1/sync/approvals", s.syncApprovals)
	route("POST /v1/sync/approvals/{id}/approve", s.syncApprove)
	route("DELETE /v1/sync/approvals/{id}", s.syncDeny)
	route("GET /v1/sync/chat-keys", s.syncChatKeys)
	route("GET /v1/sync/settings", s.syncGetSettings)
	route("PUT /v1/sync/settings", s.syncPutSettings)
	route("GET /v1/sync/backgrounds", s.syncBackgrounds)
	route("GET /v1/sync/backgrounds/{id}", s.syncBackground)
	route("PUT /v1/sync/backgrounds/{id}", s.syncPutBackground)
	route("DELETE /v1/sync/backgrounds/{id}", s.syncRemoveBackground)
	route("PUT /v1/sync/options", s.syncOptions)
	route("GET /v1/sync/cloud", s.syncCloud)
	route("PUT /v1/sync/cloud", s.syncSetCloud)
	route("GET /v1/sync/sources", s.syncSources)
	route("PUT /v1/sync/source", s.syncSetSource)
}

// syncErr turns what went wrong into something the app can show.
func syncErr(err error) error {
	if err == nil {
		return nil
	}
	var ae *sync.APIError
	switch {
	case errors.As(err, &ae):
		return &apiError{http.StatusUnprocessableEntity, "sync_" + ae.Code, ae.Message}
	case errors.Is(err, sync.ErrInsecure):
		return &apiError{http.StatusBadRequest, "insecure", err.Error()}
	case err.Error() == "Cannot reach the sync server":
		return &apiError{http.StatusServiceUnavailable, "offline", "Cannot reach the sync server. Check the address and your connection."}
	}
	return badRequest(sentence(err.Error()))
}

func (s *Server) syncStatus(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Sync.Status(r.Context()), nil
}

func (s *Server) syncNow(_ http.ResponseWriter, r *http.Request) (any, error) {
	if err := s.Sync.SyncNow(r.Context()); err != nil {
		return s.Sync.Status(r.Context()), nil // the status says what is wrong
	}
	return s.Sync.Status(r.Context()), nil
}

func (s *Server) syncAcceptWarning(_ http.ResponseWriter, r *http.Request) (any, error) {
	s.Sync.AcceptWarning()
	return s.Sync.Status(r.Context()), nil
}

// syncMethod says how a server wants people to sign in: with a password, or with a code by email.
func (s *Server) syncMethod(_ http.ResponseWriter, r *http.Request) (any, error) {
	m, err := s.Sync.Method(r.Context(), r.URL.Query().Get("server"))
	return m, syncErr(err)
}

func (s *Server) syncEmailStart(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Server string `json:"server"`
		Email  string `json:"email"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	sent, err := s.Sync.EmailStart(r.Context(), in.Server, in.Email)
	return sent, syncErr(err)
}

func (s *Server) syncEmailVerify(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Code string `json:"code"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	exists, err := s.Sync.EmailVerify(r.Context(), in.Code)
	return map[string]bool{"exists": exists}, syncErr(err)
}

func (s *Server) syncEmailCreate(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.EmailCreate(r.Context(), in.Invite, in.DeviceName)
	return map[string]string{"recovery_key": key}, syncErr(err)
}

func (s *Server) syncEmailUnlock(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		RecoveryKey string `json:"recovery_key"`
		DeviceName  string `json:"device_name"`
		Code        string `json:"code"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := s.Sync.EmailUnlock(sync.WithStepCode(r.Context(), in.Code), in.RecoveryKey, in.DeviceName); err != nil {
		return nil, syncErr(err)
	}
	return s.Sync.Status(r.Context()), nil
}

type syncLogin struct {
	Server     string `json:"server"`
	User       string `json:"user"`
	Password   string `json:"password"`
	Invite     string `json:"invite"`
	DeviceName string `json:"device_name"`
	Code       string `json:"code"` // for an account with two-step verification
}

func (s *Server) syncSignUp(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.SignUp(r.Context(), in.Server, in.User, in.Password, in.Invite, in.DeviceName)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncSignIn(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := s.Sync.SignIn(sync.WithStepCode(r.Context(), in.Code), in.Server, in.User, in.Password, in.DeviceName); err != nil {
		return nil, syncErr(err)
	}
	return s.Sync.Status(r.Context()), nil
}

func (s *Server) syncRelogin(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := s.Sync.Relogin(sync.WithStepCode(r.Context(), in.Code), in.Password); err != nil {
		return nil, syncErr(err)
	}
	return s.Sync.Status(r.Context()), nil
}

// syncSignOut keeps networks and messages unless remove_local is set. That
// choice is the person's, made in a clear dialog; it is never the default.
func (s *Server) syncSignOut(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		RemoveLocal bool `json:"remove_local"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if err := s.Sync.SignOut(r.Context()); err != nil {
		return nil, syncErr(err)
	}
	if in.RemoveLocal {
		accounts, err := s.Store.ListAccounts(r.Context())
		if err != nil {
			return nil, err
		}
		for _, a := range accounts {
			if err = s.Backend.Logout(r.Context(), a.ID); err != nil {
				return nil, err
			}
		}
		if err = s.removeMailboxes(r.Context()); err != nil {
			return nil, err
		}
	}
	return s.Sync.Status(r.Context()), nil
}

// removeMailboxes takes every mailbox off this computer. The sync has ended by then, so the other
// computers keep theirs.
func (s *Server) removeMailboxes(ctx context.Context) error {
	if s.Mail == nil {
		return nil
	}
	list, err := s.Mail.Mailboxes(ctx)
	if err != nil {
		return err
	}
	// One that uses the sign-in of another goes first.
	slices.SortStableFunc(list, func(a, b mail.Mailbox) int { return strings.Compare(b.SessionOf, a.SessionOf) })
	for _, m := range list {
		if err = s.Mail.Drop(ctx, m.ID); err != nil {
			return err
		}
	}
	return nil
}

func (s *Server) syncRecover(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		syncLogin
		RecoveryKey string `json:"recovery_key"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.RecoverWithKey(sync.WithStepCode(r.Context(), in.Code), in.Server, in.User, in.RecoveryKey, in.Password, in.DeviceName)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncStartOverRequest(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	wait, err := s.Sync.RequestStartOver(r.Context(), in.Server, in.User)
	return map[string]int64{"wait_ms": wait}, syncErr(err)
}

func (s *Server) syncStartOverConfirm(w http.ResponseWriter, r *http.Request) (any, error) {
	var in syncLogin
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, syncErr(s.Sync.ConfirmStartOver(r.Context(), in.Server, in.User))
}

func (s *Server) syncPassword(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		OldPassword  string `json:"old_password"`
		NewPassword  string `json:"new_password"`
		RevokeOthers bool   `json:"revoke_others"`
		Rotate       bool   `json:"rotate"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.ChangePassword(r.Context(), in.OldPassword, in.NewPassword, in.RevokeOthers, in.Rotate)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncNewRecoveryKey(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Password string `json:"password"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.NewRecoveryKey(r.Context(), in.Password)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncConfirmRecoveryKey(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, syncErr(s.Sync.ConfirmRecoveryKey(r.Context()))
}

func (s *Server) syncDeleteAccount(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, syncErr(s.Sync.DeleteAccount(r.Context()))
}

func (s *Server) syncDevices(_ http.ResponseWriter, r *http.Request) (any, error) {
	list, err := s.Sync.Devices(r.Context())
	return list, syncErr(err)
}

func (s *Server) syncPasskeys(_ http.ResponseWriter, r *http.Request) (any, error) {
	list, err := s.Sync.Passkeys(r.Context())
	return list, syncErr(err)
}

func (s *Server) syncRemovePasskey(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, syncErr(s.Sync.RemovePasskey(r.Context(), r.PathValue("id")))
}

func (s *Server) syncRevokeDevice(_ http.ResponseWriter, r *http.Request) (any, error) {
	_, err := s.Sync.RevokeDevice(r.Context(), r.PathValue("id"), "")
	return nil, syncErr(err)
}

// syncRevokeDeviceKey signs a device out and replaces the data key, which needs the password
// of an account that has one.
func (s *Server) syncRevokeDeviceKey(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Password string `json:"password"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.RevokeDeviceAndKey(r.Context(), r.PathValue("id"), in.Password)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncTwoStep(_ http.ResponseWriter, r *http.Request) (any, error) {
	st, err := s.Sync.TwoStep(r.Context())
	return st, syncErr(err)
}

func (s *Server) syncTwoStepSecret(http.ResponseWriter, *http.Request) (any, error) {
	st, err := s.Sync.TwoStepSecret()
	return st, syncErr(err)
}

func (s *Server) syncTwoStepOn(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Secret string `json:"secret"`
		Code   string `json:"code"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	codes, err := s.Sync.TwoStepOn(r.Context(), in.Secret, in.Code)
	return codes, syncErr(err)
}

func (s *Server) syncTwoStepCodes(_ http.ResponseWriter, r *http.Request) (any, error) {
	codes, err := s.Sync.TwoStepCodes(r.Context())
	return codes, syncErr(err)
}

func (s *Server) syncTwoStepOff(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, syncErr(s.Sync.TwoStepOff(r.Context()))
}

// syncRekey replaces the data key and the recovery key.
func (s *Server) syncRekey(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Password string `json:"password"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	key, err := s.Sync.RotateKey(r.Context(), in.Password)
	if err != nil {
		return nil, syncErr(err)
	}
	return map[string]string{"recovery_key": key}, nil
}

func (s *Server) syncPairStart(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Server string `json:"server"`
		User   string `json:"user"`
		Label  string `json:"label"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, syncErr(s.Sync.PairStart(r.Context(), in.Server, in.User, in.Label))
}

func (s *Server) syncPairStatus(_ http.ResponseWriter, r *http.Request) (any, error) {
	st, err := s.Sync.PairStatus(r.Context())
	return st, syncErr(err)
}

func (s *Server) syncPairConfirm(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Yes bool `json:"yes"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, syncErr(s.Sync.PairConfirm(r.Context(), in.Yes))
}

func (s *Server) syncApprovals(_ http.ResponseWriter, r *http.Request) (any, error) {
	list, err := s.Sync.PendingApprovals(r.Context(), r.URL.Query().Get("take"))
	return list, syncErr(err)
}

func (s *Server) syncApprove(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Code string `json:"code"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return nil, syncErr(s.Sync.Approve(r.Context(), r.PathValue("id"), in.Code))
}

func (s *Server) syncDeny(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, syncErr(s.Sync.Deny(r.Context(), r.PathValue("id")))
}

func (s *Server) syncGetSettings(http.ResponseWriter, *http.Request) (any, error) {
	return s.Sync.Settings()
}

func (s *Server) syncPutSettings(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Changes map[string]json.RawMessage `json:"changes"`
		// From is a name the screen made up for itself, to know its own changes by.
		From string `json:"from"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.From == "" {
		sync.DropOldRemovals(in.Changes)
	}
	if err := s.Sync.PutSettings(in.Changes); err != nil {
		return nil, syncErr(err)
	}
	// The other screens on this Atrium, such as a browser next to the app. Not as sync.settings: an
	// older page does not know its own changes, and loads everything again for each of those.
	if s.Hub != nil && len(in.Changes) > 0 {
		s.Hub.Publish("sync.settings.here", map[string]any{"changes": in.Changes, "from": in.From})
	}
	return nil, nil
}

func (s *Server) syncBackgrounds(http.ResponseWriter, *http.Request) (any, error) {
	return s.Sync.Backgrounds()
}

type backgroundData struct {
	Data []byte `json:"data"`
}

func (s *Server) syncBackground(_ http.ResponseWriter, r *http.Request) (any, error) {
	data, err := s.Sync.Background(r.PathValue("id"))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &apiError{http.StatusNotFound, "not_found", "This background is not there any more"}
	}
	return backgroundData{data}, err
}

func (s *Server) syncPutBackground(w http.ResponseWriter, r *http.Request) (any, error) {
	var in backgroundData
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	err := s.Sync.PutBackground(r.PathValue("id"), in.Data)
	if errors.Is(err, sync.ErrBackground) || errors.Is(err, sync.ErrBackgroundsFull) {
		return nil, badRequest(err.Error())
	}
	return nil, err
}

func (s *Server) syncRemoveBackground(_ http.ResponseWriter, r *http.Request) (any, error) {
	return nil, s.Sync.RemoveBackground(r.PathValue("id"))
}

func (s *Server) syncOptions(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		DeviceSettings *bool `json:"device_settings"`
		ConnectSkipped *bool `json:"connect_skipped"`
		MailPasswords  *bool `json:"mail_passwords"`
		// MailSignedIn is the id of a web mailbox whose page is signed in on this computer.
		MailSignedIn string `json:"mail_signed_in"`
		WebAccess    *bool  `json:"web_access"`
		WebMail      *bool  `json:"web_mail"`
		// WebMailDeny is a no to a browser that asked for web_mail.
		WebMailDeny bool `json:"web_mail_deny"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.DeviceSettings != nil {
		if err := s.Sync.SetDeviceSettings(*in.DeviceSettings); err != nil {
			return nil, err
		}
	}
	if in.ConnectSkipped != nil {
		s.Sync.SetConnectSkipped(*in.ConnectSkipped)
	}
	if in.MailPasswords != nil {
		if err := s.Sync.SetMailPasswords(*in.MailPasswords); err != nil {
			return nil, syncErr(err)
		}
	}
	if in.MailSignedIn != "" {
		if err := s.Sync.MailSignedIn(r.Context(), in.MailSignedIn); err != nil {
			return nil, mailError(err)
		}
	}
	if in.WebAccess != nil {
		if s.Sync.WebLogin() == nil {
			return nil, badRequest("Sign in to your Atrium account first")
		}
		if err := s.Sync.SetWebAccess(*in.WebAccess); err != nil {
			return nil, err
		}
		// Whoever turns it on again later decides about mail again.
		if !*in.WebAccess {
			if err := s.Sync.SetWebMail(false); err != nil {
				return nil, err
			}
			if err := s.forgetPush(r.Context(), false); err != nil {
				return nil, err
			}
		}
	}
	if in.WebMail != nil {
		if *in.WebMail && !s.Sync.WebAccess() {
			return nil, badRequest("Turn on “Open this computer elsewhere” first")
		}
		if err := s.Sync.SetWebMail(*in.WebMail); err != nil {
			return nil, err
		}
		if !*in.WebMail {
			if err := s.forgetPush(r.Context(), true); err != nil {
				return nil, err
			}
		}
	}
	if in.WebMailDeny {
		s.Sync.DenyWebMail()
	}
	return s.Sync.Status(r.Context()), nil
}

func (s *Server) forgetPush(ctx context.Context, mailOnly bool) error {
	if s.Push == nil {
		return nil
	}
	return s.Push.Forget(ctx, mailOnly)
}

func (s *Server) syncChatKeys(_ http.ResponseWriter, r *http.Request) (any, error) {
	keys, err := s.Sync.ChatKeys(r.Context())
	return keys, syncErr(err)
}
