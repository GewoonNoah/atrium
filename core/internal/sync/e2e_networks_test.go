package sync_test

import (
	"context"
	"testing"
)

func TestNetworksAppearOnASecondComputerAfterTheFirstRound(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	b := newDevice(t, "beta")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	// Right after signing in, before any round: the list is not known yet, but the
	// status must say so instead of claiming there is nothing.
	if st := b.eng.Status(ctx); st.NetworksKnown {
		t.Error("networks reported as known before the first round")
	}
	b.sync()
	st := b.eng.Status(ctx)
	if !st.NetworksKnown {
		t.Fatal("networks not known after the first round")
	}
	if len(st.Networks) != 1 || st.Networks[0].Network != "signal" || len(st.Networks[0].Devices) != 2 {
		t.Fatalf("networks on beta: %+v", st.Networks)
	}
}

// Later rounds must not clear what the other computer wrote: the scan used to see
// the other computer's flag as gone here and emptied the whole entry.
func TestNetworkListSurvivesManyRoundsOnBothComputers(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	e := newServer(t, nil)
	a := newDevice(t, "alpha", "bob")
	b := newDevice(t, "beta")
	signUp(t, e, a)
	a.sync()
	signIn(t, e, b, pass1)
	for i := 0; i < 5; i++ {
		b.sync()
		a.sync()
	}
	for _, d := range []*device{a, b} {
		st := d.eng.Status(ctx)
		if len(st.Networks) != 1 || len(st.Networks[0].Devices) != 2 {
			t.Fatalf("networks on %s after several rounds: %+v", d.name, st.Networks)
		}
	}
}
