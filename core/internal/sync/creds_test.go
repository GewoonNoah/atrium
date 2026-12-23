package sync

import (
	"bytes"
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
