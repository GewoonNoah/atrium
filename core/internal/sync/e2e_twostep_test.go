package sync_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	async "github.com/IAMichan/atrium/core/internal/sync"
)

func TestTwoStepOnANewComputer(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a, b := newDevice(t, "alpha"), newDevice(t, "beta")
	key, err := a.eng.SignUp(ctx, e.url, "Alex", pass1, invite, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if st, err := a.eng.TwoStep(ctx); err != nil || !st.Available || st.On {
		t.Fatal(st, err)
	}
	sec, err := a.eng.TwoStepSecret()
	if err != nil || !strings.Contains(sec.URI, "secret="+sec.Secret) {
		t.Fatal(sec, err)
	}
	if _, err = a.eng.TwoStepOn(ctx, sec.Secret, "nope"); err == nil {
		t.Fatal("it went on without a code of the app")
	}
	on, err := a.eng.TwoStepOn(ctx, sec.Secret, async.TotpForTests(sec.Secret))
	if err != nil {
		t.Fatal(err)
	}

	var ae *async.APIError
	if err = b.eng.SignIn(ctx, e.url, "alex", pass1, "beta"); !errors.As(err, &ae) || ae.Code != "second_step" {
		t.Fatal(err)
	}
	if err = b.eng.SignIn(async.WithStepCode(ctx, on.Codes[0]), e.url, "alex", pass1, "beta"); err != nil {
		t.Fatal(err)
	}
	// One code is enough to set a new password and be signed in.
	c := newDevice(t, "gamma")
	if _, err = c.eng.RecoverWithKey(async.WithStepCode(ctx, on.Codes[1]), e.url, "alex", key, pass2, "gamma"); err != nil {
		t.Fatal(err)
	}
	if err = c.eng.SyncNow(ctx); err != nil {
		t.Fatal(err)
	}
	if again, err := c.eng.TwoStepCodes(ctx); err != nil || len(again.Codes) != 10 {
		t.Fatal(again, err)
	}
	if err = c.eng.TwoStepOff(ctx); err != nil {
		t.Fatal(err)
	}
	if st, err := c.eng.TwoStep(ctx); err != nil || st.On || st.BackupLeft != 0 {
		t.Fatal(st, err)
	}
}
