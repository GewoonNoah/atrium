package sync

import (
	"bytes"
	"errors"
	"os"
	"testing"
)

func TestCredentialsRoundTripAndAreNotPlainOnWindows(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	key := bytes.Repeat([]byte{7}, 32)
	in := &Credentials{Server: "https://sync.example", User: "alex", Token: "tok-123", DataKey: key, DeviceID: "d1"}
	if err := saveCreds(dir, in); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(credPath(dir))
	if err != nil {
		t.Fatal(err)
	}
	if CredentialProtection() == "windows-dpapi" && (bytes.Contains(raw, []byte("tok-123")) || bytes.Contains(raw, key)) {
		t.Error("credentials are readable in the file")
	}
	out, err := loadCreds(dir)
	if err != nil || out == nil || out.Token != "tok-123" || !bytes.Equal(out.DataKey, key) {
		t.Fatalf("round trip: %+v %v", out, err)
	}
	// Damaged or foreign sealed data is treated as signed out, never a crash.
	if err = os.WriteFile(credPath(dir), []byte(sealedPrefix+"AAAA"), 0o600); err != nil {
		t.Fatal(err)
	}
	if c, err := loadCreds(dir); c != nil || err != nil {
		t.Errorf("damaged file: %+v %v", c, err)
	}
}

func TestPlainCredentialsAreSealedOnNextLoad(t *testing.T) {
	t.Parallel()
	if CredentialProtection() != "windows-dpapi" {
		t.Skip("only Windows seals the file")
	}
	dir := t.TempDir()
	plain := `{"server":"x","user":"a","token":"tok-9","data_key":"` +
		"BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=" + `"}`
	if err := os.WriteFile(credPath(dir), []byte(plain), 0o600); err != nil {
		t.Fatal(err)
	}
	if c, _ := loadCreds(dir); c == nil || c.Token != "tok-9" {
		t.Fatal("plain file not read")
	}
	raw, _ := os.ReadFile(credPath(dir))
	if bytes.Contains(raw, []byte("tok-9")) {
		t.Error("plain file was not sealed")
	}
}

func withFileKey(t *testing.T, key []byte) {
	t.Helper()
	if err := SetFileKey(key); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { fileKey = nil })
}

func TestCredentialsSealedWithAKey(t *testing.T) {
	if protectedBy == "windows-dpapi" {
		t.Skip("Windows has a way of its own")
	}
	dir, key := t.TempDir(), bytes.Repeat([]byte{7}, 32)
	in := &Credentials{Server: "https://sync.example", User: "alex", Token: "tok-123", DataKey: key, DeviceID: "d1"}
	if err := saveCreds(dir, in); err != nil {
		t.Fatal(err)
	}

	// One from before is sealed as soon as there is a key.
	withFileKey(t, bytes.Repeat([]byte{1}, 32))
	for range 2 {
		out, err := loadCreds(dir)
		if err != nil || out == nil || out.Token != "tok-123" || !bytes.Equal(out.DataKey, key) {
			t.Fatalf("%+v %v", out, err)
		}
		raw, _ := os.ReadFile(credPath(dir))
		if !bytes.HasPrefix(raw, []byte(keyedPrefix)) || bytes.Contains(raw, []byte("tok-123")) || bytes.Contains(raw, []byte("alex")) {
			t.Fatalf("not sealed: %s", raw)
		}
	}
	sealed, _ := os.ReadFile(credPath(dir))

	// Without that key it is locked, and stays as it was for when the key is back.
	for _, k := range [][]byte{nil, bytes.Repeat([]byte{2}, 32)} {
		withFileKey(t, k)
		if c, err := loadCreds(dir); c != nil || !errors.Is(err, ErrLocked) {
			t.Fatalf("%+v %v", c, err)
		}
		if _, err := PlainLogin(dir); !errors.Is(err, ErrLocked) {
			t.Fatal(err)
		}
	}
	if now, _ := os.ReadFile(credPath(dir)); !bytes.Equal(now, sealed) {
		t.Fatal("a locked sign-in was changed")
	}

	// Signing in again takes its place.
	if old, err := SaveLogin(dir, in, nil); err != nil || old != nil {
		t.Fatal(old, err)
	}
	if c, err := loadCreds(dir); err != nil || c == nil {
		t.Fatal(c, err)
	}
	if _, err := ParseFileKey("c2hvcnQ="); err == nil {
		t.Error("took a short key")
	}
}
