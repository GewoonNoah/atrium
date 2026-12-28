// Package proto holds the wire types shared by the sync server and the
// client. Everything a user would call content (names, settings, messages)
// only ever appears inside the sealed blobs; the server sees opaque bytes.
package proto

// Format is the version of the sealed record format.
const Format = 1

// KDF are the Argon2id parameters, stored with the account so they can be
// raised later without locking anyone out.
type KDF struct {
	Time      uint32 `json:"t"`
	MemoryKiB uint32 `json:"m"`
	Threads   uint8  `json:"p"`
}

// Account holds everything the server keeps about the keys of an account.
// All of it is either public (salt, parameters) or useless without the
// password or the recovery key.
type Account struct {
	Salt         []byte `json:"salt"`
	KDF          KDF    `json:"kdf"`
	AuthKey      []byte `json:"auth_key"`      // derived from the password; hashed again by the server
	WrappedKey   []byte `json:"wrapped_key"`   // data key sealed with the password wrap key
	KeyCheck     []byte `json:"key_check"`     // a known value sealed with the data key
	ProofKey     []byte `json:"proof_key"`     // public key derived from the data key: checks proofs that a device has it
	RecoveryAuth []byte `json:"recovery_auth"` // derived from the recovery key
	RecoveryBlob []byte `json:"recovery_blob"` // data key sealed with the recovery key
}

// Ways to sign in (AuthInfo.Method).
const (
	MethodPassword = "password"
	MethodInfaris  = "infaris"
)

// IdentityHeader carries the token of Infaris Auth on the calls that are made before
// there is a session. It says who asks; it opens nothing by itself.
const IdentityHeader = "X-Atrium-Identity"

// InfarisPrefix starts the account name of everybody who signs in with Infaris Auth.
// The rest is their user id there, so the server never stores the address.
const InfarisPrefix = "infaris:"

// AuthInfo is how a server wants people to sign in.
type AuthInfo struct {
	Method string `json:"method"`
	URL    string `json:"url,omitempty"` // of the Infaris Auth project
	Key    string `json:"key,omitempty"` // its publishable key
	Invite bool   `json:"invite,omitempty"`
	// Passwords says that accounts from before Infaris Auth can still sign in with theirs.
	Passwords bool `json:"passwords,omitempty"`
	// Cloud is the address of the service that runs an Atrium for an account (docs/cloud.md).
	Cloud string `json:"cloud,omitempty"`
	// Moved says that the page in the browser has a new address. Apps keep syncing with the old one.
	Moved *Moved `json:"moved,omitempty"`
}

// Moved has the old and the new address of the page, such as https://atrium.example.org.
type Moved struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// IdentityResponse says which account belongs to an identity token.
type IdentityResponse struct {
	User   string `json:"user"`
	Exists bool   `json:"exists"`
}

type SignupRequest struct {
	User   string `json:"user"`
	Invite string `json:"invite,omitempty"`
	Account
}

type Session struct {
	Token    string `json:"token"`
	DeviceID string `json:"device_id"`
	UserID   string `json:"user_id"`
	Epoch    int64  `json:"epoch"`
}

type PreloginRequest struct {
	User string `json:"user"`
}

type PreloginResponse struct {
	Salt []byte `json:"salt"`
	KDF  KDF    `json:"kdf"`
}

type LoginRequest struct {
	User    string `json:"user"`
	AuthKey []byte `json:"auth_key"`
	// Code is for an account with two-step verification: of the authenticator app, or a backup code.
	Code string `json:"code,omitempty"`
}

type LoginResponse struct {
	Session
	Salt       []byte `json:"salt"`
	KDF        KDF    `json:"kdf"`
	WrappedKey []byte `json:"wrapped_key"`
	KeyCheck   []byte `json:"key_check"`
}

// Device is one signed-in session. The name lives in an encrypted record.
type Device struct {
	ID       string `json:"id"`
	Created  int64  `json:"created"`
	LastSeen int64  `json:"last_seen"`
	Current  bool   `json:"current"`
}

type AccountInfo struct {
	UserID            string `json:"user_id"`
	Epoch             int64  `json:"epoch"`
	Rev               int64  `json:"rev"`
	UsedBytes         int64  `json:"used_bytes"`
	QuotaBytes        int64  `json:"quota_bytes"`
	RecoveryConfirmed bool   `json:"recovery_confirmed"`
	ResetPendingUntil int64  `json:"reset_pending_until,omitempty"`
	ResetCancelledAt  int64  `json:"reset_cancelled_at,omitempty"`
	KeyCheck          []byte `json:"key_check,omitempty"`
	Created           int64  `json:"created"`
	// Fresh says that this session signed in just now, so a browser may still add a passkey.
	Fresh bool `json:"fresh,omitempty"`
}

// TwoStep is whether signing in with a password or a recovery key also takes a code.
type TwoStep struct {
	On         bool `json:"on"`
	BackupLeft int  `json:"backup_left"`
}

// TwoStepRequest turns it on. The secret is what the authenticator app got, and the code shows that.
type TwoStepRequest struct {
	Secret []byte `json:"secret"`
	Code   string `json:"code"`
	Proof  *Proof `json:"proof"`
}

// Bind is what the proof covers.
func (r *TwoStepRequest) Bind() []byte { return bind(r.Secret) }

// BackupCodes are shown once. Each takes the place of the authenticator app one time.
type BackupCodes struct {
	Codes []string `json:"codes"`
}

// Proof shows that a device has the data key: a signature over a one-time
// challenge of the server, for one action and the data of that request.
type Proof struct {
	Challenge string `json:"challenge"`
	Sig       []byte `json:"sig"`
}

type ChallengeResponse struct {
	ID        string `json:"id"`
	Challenge []byte `json:"challenge"`
}

// SetPasswordRequest replaces the password wrap. Either the old password (OldAuthKey)
// or proof of the data key is needed.
type SetPasswordRequest struct {
	OldAuthKey   []byte `json:"old_auth_key,omitempty"`
	Proof        *Proof `json:"proof,omitempty"`
	Salt         []byte `json:"salt"`
	KDF          KDF    `json:"kdf"`
	AuthKey      []byte `json:"auth_key"`
	WrappedKey   []byte `json:"wrapped_key"`
	RevokeOthers bool   `json:"revoke_others"`
}

// SetRecoveryRequest replaces the recovery key without touching the data.
type SetRecoveryRequest struct {
	Proof        *Proof `json:"proof"`
	RecoveryAuth []byte `json:"recovery_auth"`
	RecoveryBlob []byte `json:"recovery_blob"`
}

type RecoverBlobRequest struct {
	User         string `json:"user"`
	RecoveryAuth []byte `json:"recovery_auth"`
}

type RecoverBlobResponse struct {
	RecoveryBlob []byte `json:"recovery_blob"`
	KeyCheck     []byte `json:"key_check"`
}

// RecoverResetRequest sets a new password with the recovery key, and
// replaces the recovery key too (a used key is never valid twice).
type RecoverResetRequest struct {
	User         string `json:"user"`
	RecoveryAuth []byte `json:"recovery_auth"`
	NewSalt      []byte `json:"new_salt"`
	NewKDF       KDF    `json:"new_kdf"`
	NewAuthKey   []byte `json:"new_auth_key"`
	NewWrapped   []byte `json:"new_wrapped"`
	NewRecAuth   []byte `json:"new_recovery_auth"`
	NewRecBlob   []byte `json:"new_recovery_blob"`
	Code         string `json:"code,omitempty"` // as in LoginRequest
}

// RecoverResetResponse signs the device in, for an account with two-step verification. Without that
// it is empty, and the device signs in with the new password.
type RecoverResetResponse struct {
	Session
}

type DeleteAccountRequest struct {
	AuthKey []byte `json:"auth_key,omitempty"`
	Proof   *Proof `json:"proof,omitempty"`
}

type ResetRequest struct {
	User string `json:"user"`
	// Either of these makes the wait short; with neither it is the long one.
	AuthKey      []byte `json:"auth_key,omitempty"`
	RecoveryAuth []byte `json:"recovery_auth,omitempty"`
}

// Record is one sealed item as the server stores it.
type Record struct {
	ID   string `json:"id"`
	Rev  int64  `json:"rev,omitempty"`
	Blob []byte `json:"blob"`
}

type ChangesResponse struct {
	// Rev and Tag identify the newest commit; a client keeps both as its cursor.
	Rev     int64    `json:"rev"`
	Tag     string   `json:"tag"`
	Records []Record `json:"records"`
	More    bool     `json:"more,omitempty"`
	// Reset says the cursor is not one of this server's commits (a backup was
	// restored or the history was trimmed): pull everything and push again.
	Reset bool  `json:"reset,omitempty"`
	Epoch int64 `json:"epoch"`
}

type PushItem struct {
	ID   string `json:"id"`
	Base int64  `json:"base"` // revision the client merged on; 0 for a new record
	Blob []byte `json:"blob"`
}

type PushRequest struct {
	Items []PushItem `json:"items"`
}

type PushResult struct {
	ID       string  `json:"id"`
	OK       bool    `json:"ok"`
	Rev      int64   `json:"rev,omitempty"`
	Conflict *Record `json:"conflict,omitempty"`
}

type PushResponse struct {
	Rev     int64        `json:"rev"`
	Tag     string       `json:"tag"`
	Results []PushResult `json:"results"`
}

// Pairing: a new device asks an existing one to approve it.
type PairStartRequest struct {
	User   string `json:"user"`
	Label  string `json:"label"`  // a generic platform label, shown to the approver
	Commit []byte `json:"commit"` // hash of the new device's public key and a nonce
}

type PairStartResponse struct {
	ID     string `json:"id"`
	Secret string `json:"secret"`
}

type PairOfferRequest struct {
	PublicKey []byte `json:"public_key"`
}

type PairRevealRequest struct {
	PublicKey []byte `json:"public_key"`
	Nonce     []byte `json:"nonce"`
}

type PairApproveRequest struct {
	Sealed []byte `json:"sealed"`
}

// PairApproveResponse gives the approving device the session of the new one.
// The server keeps only a hash of its token; the approver seals the token to
// the new device together with the data key.
type PairApproveResponse struct {
	Session
}

// PairPayload is what the approver seals for the new device.
type PairPayload struct {
	DataKey  []byte `json:"k"`
	Token    string `json:"t"`
	DeviceID string `json:"d"`
	UserID   string `json:"u"`
	Epoch    int64  `json:"e"`
	KDF      KDF    `json:"x"`
}

// Re-keying: all records are sealed again under a new data key.
type RekeyStageRequest struct {
	ID    string     `json:"id"`
	Items []PushItem `json:"items"`
	// Taking over a staging another session started needs the password or a proof.
	OldAuthKey []byte `json:"old_auth_key,omitempty"`
	Proof      *Proof `json:"proof,omitempty"`
}

// TakeoverBind is what a proof for taking over a staging covers.
func TakeoverBind(id string) []byte { return bind([]byte(id)) }

// RevokeDeviceRequest is the body for signing out another device. A session token alone is
// not enough: the password or a proof of the data key is.
type RevokeDeviceRequest struct {
	OldAuthKey []byte `json:"old_auth_key,omitempty"`
	Proof      *Proof `json:"proof,omitempty"`
}

// RevokeBind is what a proof for signing out one device covers.
func RevokeBind(id string) []byte { return bind([]byte(id)) }

// ProofRequest is the body of the other actions a session token alone may not do: confirming the
// recovery key and approving a new device.
type ProofRequest struct {
	OldAuthKey []byte `json:"old_auth_key,omitempty"`
	Proof      *Proof `json:"proof,omitempty"`
}

// PairApproveBind is what a proof for approving one new device covers.
func PairApproveBind(id string) []byte { return bind([]byte(id)) }

type RekeyCommitRequest struct {
	ID           string `json:"id"`
	Count        int    `json:"count"`
	StageHash    []byte `json:"stage_hash"` // over all staged records, sorted by id
	AtRev        int64  `json:"at_rev"`
	OldAuthKey   []byte `json:"old_auth_key,omitempty"`
	Proof        *Proof `json:"proof,omitempty"`
	Salt         []byte `json:"salt"`
	KDF          KDF    `json:"kdf"`
	AuthKey      []byte `json:"auth_key"`
	WrappedKey   []byte `json:"wrapped_key"`
	KeyCheck     []byte `json:"key_check"`
	ProofKey     []byte `json:"proof_key"`
	RecoveryAuth []byte `json:"recovery_auth"`
	RecoveryBlob []byte `json:"recovery_blob"`
	// RevokeOthers signs out every session but this one.
	RevokeOthers bool `json:"revoke_others"`
}

// PairState is what both sides can see of a pairing.
type PairState struct {
	ID       string   `json:"id"`
	State    string   `json:"state"` // waiting, offered, revealed, approved, denied
	Label    string   `json:"label,omitempty"`
	Commit   []byte   `json:"commit,omitempty"`
	OfferKey []byte   `json:"offer_key,omitempty"`
	NewKey   []byte   `json:"new_key,omitempty"`
	Nonce    []byte   `json:"nonce,omitempty"`
	Sealed   []byte   `json:"sealed,omitempty"`
	Session  *Session `json:"session,omitempty"`
	Created  int64    `json:"created,omitempty"`
}

type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}
