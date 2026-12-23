package proto

// Atrium in the cloud: a service that runs an always-on Atrium for an account. See docs/cloud.md.

// CloudAction is what the proof for a session of the cloud is made for.
const CloudAction = "cloud-session"

// States of CloudStatus.
const (
	CloudOff      = "off"
	CloudOn       = "on"
	CloudLocked   = "locked"   // the service started again, or the person locked it: it waits for the key
	CloudStopped  = "stopped"  // signed out, or from before a new key: turning it on again goes on with the same chats
	CloudDeleting = "deleting" // turned off; the networks are signed out and the chats removed
)

// CloudStatus is what the service says about the account that asks.
type CloudStatus struct {
	State    string `json:"state"`
	DeviceID string `json:"device_id,omitempty"`
	// Full says that it takes no new accounts now.
	Full bool `json:"full,omitempty"`
	// Paused says that the person locked it, so that no device may unlock it by itself.
	Paused bool `json:"paused,omitempty"`
}

// CloudOnRequest gives the service what a computer of the account has. The session that belongs to
// it is the bearer token of the request.
type CloudOnRequest struct {
	DataKey  []byte `json:"data_key"`
	DeviceID string `json:"device_id"`
	User     string `json:"user"` // how the person knows the account: a name or an address
	// OldKey is crypt.CloudKey of the data key from before, when that was replaced meanwhile.
	OldKey []byte `json:"old_key,omitempty"`
}

// CloudOffRequest shows with a proof for CloudAction that it comes from a computer or browser of the
// account. Older apps send the data key itself.
type CloudOffRequest struct {
	Proof   *Proof `json:"proof,omitempty"`
	DataKey []byte `json:"data_key,omitempty"`
	// Key is crypt.CloudKey. With it a locked one can sign out of its networks before it goes.
	Key []byte `json:"key,omitempty"`
}

// CloudUnlockRequest has crypt.CloudKey of the account. The data key itself is not needed.
type CloudUnlockRequest struct {
	Key []byte `json:"key"`
	// Asked says that the person asked for it, which also ends Paused.
	Asked bool `json:"asked,omitempty"`
}

// CloudLockRequest makes the service forget the key and stop, with a proof for CloudAction.
type CloudLockRequest struct {
	Proof *Proof `json:"proof"`
}

// CloudKeyRequest is sent after the data key was replaced: both are crypt.CloudKey.
type CloudKeyRequest struct {
	Old []byte `json:"old"`
	New []byte `json:"new"`
}
