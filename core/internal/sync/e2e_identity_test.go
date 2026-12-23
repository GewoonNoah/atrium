package sync_test

import (
	"context"
	"testing"

	"github.com/IAMichan/atrium/core/internal/infarisauth/authtest"
	async "github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/syncserver"
)

const mail = "sanne@example.com"

func confirm(t *testing.T, d *device, url string) bool {
	t.Helper()
	ctx := context.Background()
	sent, err := d.eng.EmailStart(ctx, url, " Sanne@Example.com ")
	if err != nil || sent.CodeLength != 6 || sent.Email != mail {
		t.Fatalf("start: %+v %v", sent, err)
	}
	if _, err = d.eng.EmailVerify(ctx, "000000"); err == nil {
		t.Fatal("a wrong code was accepted")
	}
	exists, err := d.eng.EmailVerify(ctx, authtest.Code)
	if err != nil {
		t.Fatal(err)
	}
	return exists
}

func TestSignInWithACodeByEmail(t *testing.T) {
	t.Parallel()
	p := authtest.New(t)
	s := newServer(t, func(c *syncserver.Config) {
		c.Signup, c.AuthURL, c.AuthKey = syncserver.SignupOpen, p.URL, authtest.Key
	})
	ctx := context.Background()
	a, b, c := newDevice(t, "A", "+1"), newDevice(t, "B", "+1"), newDevice(t, "C", "+1")

	if m, err := a.eng.Method(ctx, s.url); err != nil || m.Method != "infaris" || m.Invite || !m.Open {
		t.Fatalf("method: %+v %v", m, err)
	}
	if _, err := a.eng.EmailCreate(ctx, "", ""); err == nil {
		t.Fatal("an account was made without a confirmed address")
	}
	if confirm(t, a, s.url) {
		t.Fatal("there is no account yet")
	}
	key, err := a.eng.EmailCreate(ctx, "", "A")
	if err != nil {
		t.Fatal(err)
	}
	if st := a.eng.Status(ctx); st.User != mail || st.Method != "infaris" {
		t.Fatalf("status: %+v", st)
	}
	a.sync()

	// The second computer, with the recovery key.
	if !confirm(t, b, s.url) {
		t.Fatal("the account was not found")
	}
	if err = b.eng.EmailUnlock(ctx, "not a key", "B"); err == nil {
		t.Fatal("a mistyped key was accepted")
	}
	if err = b.eng.EmailUnlock(ctx, key, "B"); err != nil {
		t.Fatal(err)
	}
	b.sync()
	if !b.eng.Status(ctx).RecoveryConfirmed {
		t.Error("still asks to save the key that was just used")
	}

	// A new recovery key needs no password, and shuts the other computer out until it has it.
	next, err := a.eng.RotateKey(ctx, "")
	if err != nil || next == key {
		t.Fatalf("rotate: %v", err)
	}
	a.sync()
	_ = b.eng.SyncNow(ctx)
	if st := b.eng.Status(ctx); st.State != async.StateNeedsKey {
		t.Fatalf("B is %s", st.State)
	}
	confirm(t, b, s.url)
	if err = b.eng.EmailUnlock(ctx, key, "B"); err == nil {
		t.Fatal("the old key still works")
	}
	if err = b.eng.EmailUnlock(ctx, next, "B"); err != nil {
		t.Fatal(err)
	}
	b.sync()

	// The third computer, approved on the first.
	confirm(t, c, s.url)
	if err = c.eng.PairStart(ctx, "", "", "Test computer"); err != nil {
		t.Fatal(err)
	}
	if list, err := a.eng.Approvals(ctx); err != nil || len(list) != 1 {
		t.Fatalf("approvals: %v %v", list, err)
	}
	st, err := c.eng.PairStatus(ctx)
	if err != nil || st.Code == "" {
		t.Fatalf("pair: %+v %v", st, err)
	}
	list, _ := a.eng.Approvals(ctx)
	if err = a.eng.Approve(ctx, list[0].ID, st.Code); err != nil {
		t.Fatal(err)
	}
	if st, err = c.eng.PairStatus(ctx); err != nil || st.State != "approved" {
		t.Fatalf("pair: %+v %v", st, err)
	}
	c.sync()
	if got := c.eng.Status(ctx).User; got != mail {
		t.Fatalf("C is %q", got)
	}

	// Signing a computer out can replace the key without a password.
	devs, err := a.eng.Devices(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range devs {
		if d.ID == b.eng.Status(ctx).DeviceID {
			if k, err := a.eng.RevokeDeviceAndKey(ctx, d.ID, ""); err != nil || k == "" || k == next {
				t.Fatalf("revoke: %v", err)
			}
		}
	}
}
