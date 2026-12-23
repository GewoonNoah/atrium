package crypt

import (
	"crypto/ecdh"
	"encoding/json"
	"os"
	"testing"

	"github.com/IAMichan/atrium/core/internal/sync/proto"
)

// The browser has its own version of these steps (app/src/renderer/src/web/crypto.ts). Both
// are held against the same file. ATRIUM_WRITE_VECTORS=1 writes it again.
const vectorFile = "testdata/web.json"

type webVectors struct {
	RecoveryKey string    `json:"recovery_key"`
	User        string    `json:"user"`
	Salt        []byte    `json:"salt"`
	KDF         proto.KDF `json:"kdf"`
	Auth        []byte    `json:"auth"`
	Wrapped     []byte    `json:"wrapped"`
	DataKey     []byte    `json:"data_key"`
	KeyCheck    []byte    `json:"key_check"`
	CloudKey    []byte    `json:"cloud_key"`
	Proof       []byte    `json:"proof"` // over the salt, as the challenge
	Account     string    `json:"account"`
	Label       []byte    `json:"label"` // sealed "Desk é"

	Host       string   `json:"host"`
	Private    []byte   `json:"private"` // of the browser
	Hello      []byte   `json:"hello"`
	Answer     []byte   `json:"answer"`
	ToHost     [][]byte `json:"to_host"`     // sealed "one", "two"
	FromHost   [][]byte `json:"from_host"`   // sealed "three", "four"
	PairNonce  []byte   `json:"pair_nonce"`  // of the browser, with the same private key
	PairCommit []byte   `json:"pair_commit"` // of the browser
	PairOffer  []byte   `json:"pair_offer"`  // public key of the computer
	PairCode   string   `json:"pair_code"`
	PairSealed []byte   `json:"pair_sealed"` // sealed "payload"
}

func fixedKey(t *testing.T, raw []byte) *ecdh.PrivateKey {
	t.Helper()
	k, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func writeVectors(t *testing.T) {
	t.Helper()
	k := proto.KDF{Time: 2, MemoryKiB: 256, Threads: 4}
	v := webVectors{RecoveryKey: NewRecoveryKey().Format(), User: "infaris:User-1", Salt: NewSalt(), KDF: k, DataKey: NewDataKey(),
		Account: "account-1", Host: "device-1", Private: Random(32), PairNonce: Random(16)}
	cr := FromPassword(v.RecoveryKey, v.Salt, k)
	v.Auth, v.Wrapped, v.KeyCheck = cr.Auth, WrapKey(cr.Wrap, v.DataKey, v.User), KeyCheck(v.DataKey)
	v.CloudKey = CloudKey(v.DataKey)
	v.Proof = ProofSign(v.DataKey, v.Salt, proto.CloudAction, nil)
	v.Label = SealRecord(v.DataKey, v.Account, proto.RelayLabelID, []byte("Desk é"))

	o := &ChannelOffer{psk: derive(v.DataKey, "relay"), host: v.Host, priv: fixedKey(t, v.Private)}
	pub := o.priv.PublicKey().Bytes()
	v.Hello = append(append([]byte{}, pub...), helloMAC(o.psk, "client", v.Host, pub)...)
	host, answer, err := AnswerChannel(v.DataKey, v.Host, v.Hello)
	if err != nil {
		t.Fatal(err)
	}
	v.Answer = answer
	client, err := o.Accept(answer)
	if err != nil {
		t.Fatal(err)
	}
	v.ToHost = [][]byte{client.Seal([]byte("one")), client.Seal([]byte("two"))}
	v.FromHost = [][]byte{host.Seal([]byte("three")), host.Seal([]byte("four"))}

	v.PairCommit = PairCommit(pub, v.PairNonce)
	old := NewPairOld(v.PairCommit)
	sess, err := old.Reveal(pub, v.PairNonce)
	if err != nil {
		t.Fatal(err)
	}
	v.PairOffer, v.PairCode, v.PairSealed = old.Public(), sess.Code(), sess.Seal([]byte("payload"))
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(vectorFile, append(raw, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestWebVectors(t *testing.T) {
	if os.Getenv("ATRIUM_WRITE_VECTORS") == "1" {
		writeVectors(t)
	}
	raw, err := os.ReadFile(vectorFile)
	if err != nil {
		t.Fatal(err)
	}
	var v webVectors
	if err = json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	cr := FromPassword(v.RecoveryKey, v.Salt, v.KDF)
	key, err := UnwrapKey(cr.Wrap, v.Wrapped, v.User)
	if err != nil || !Equal(key, v.DataKey) || !Equal(cr.Auth, v.Auth) || !VerifyKeyCheck(key, v.KeyCheck) {
		t.Fatal("signing in changed")
	}
	if !Equal(ProofSign(key, v.Salt, proto.CloudAction, nil), v.Proof) {
		t.Fatal("proofs changed")
	}
	if !Equal(CloudKey(key), v.CloudKey) {
		t.Fatal("the key of the cloud changed")
	}
	if name, err := OpenRecord(key, v.Account, proto.RelayLabelID, v.Label); err != nil || string(name) != "Desk é" {
		t.Fatal("records changed")
	}
	o := &ChannelOffer{psk: derive(key, "relay"), host: v.Host, priv: fixedKey(t, v.Private)}
	ch, err := o.Accept(v.Answer)
	if err != nil {
		t.Fatal(err)
	}
	for i, want := range []string{"three", "four"} {
		if got, err := ch.Open(v.FromHost[i]); err != nil || string(got) != want {
			t.Fatal("the channel changed")
		}
	}
	for i, text := range []string{"one", "two"} {
		if !Equal(ch.Seal([]byte(text)), v.ToHost[i]) {
			t.Fatal("the channel changed")
		}
	}
	pk := &PairKey{fixedKey(t, v.Private)}
	sess, err := pk.Session(v.PairOffer, pk.Public(), v.PairOffer, v.PairNonce)
	if err != nil || sess.Code() != v.PairCode || !Equal(PairCommit(pk.Public(), v.PairNonce), v.PairCommit) {
		t.Fatal("pairing changed")
	}
	if got, err := sess.Open(v.PairSealed); err != nil || string(got) != "payload" {
		t.Fatal("pairing changed")
	}
}
