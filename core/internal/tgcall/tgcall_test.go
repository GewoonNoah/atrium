package tgcall

import (
	"bytes"
	"encoding/hex"
	"errors"
	"testing"
)

// prime is the group that Telegram uses, from the examples in its documentation.
const prime = "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c3720fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b"

func pair(t *testing.T) (caller, callee []byte) {
	t.Helper()
	p, _ := hex.DecodeString(prime)
	a, err := NewExchange(3, p, bytes.Repeat([]byte{7}, KeySize))
	if err != nil {
		t.Fatal(err)
	}
	b, err := NewExchange(3, p, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !Kept(a.Promise(), a.Public()) || Kept(a.Promise(), b.Public()) {
		t.Fatal("the promise does not hold")
	}
	k1, p1, err1 := a.Key(b.Public())
	k2, p2, err2 := b.Key(a.Public())
	if err1 != nil || err2 != nil || !bytes.Equal(k1, k2) || p1 != p2 || len(k1) != KeySize {
		t.Fatal("the keys differ", err1, err2)
	}
	for _, bad := range [][]byte{{1}, p, make([]byte, KeySize)} {
		if _, _, err := a.Key(bad); !errors.Is(err, ErrUnsafe) {
			t.Errorf("a weak value was taken")
		}
	}
	return k1, k2
}

func TestWeakGroup(t *testing.T) {
	p, _ := hex.DecodeString(prime)
	p[len(p)-1] ^= 2
	if _, err := NewExchange(3, p, nil); !errors.Is(err, ErrUnsafe) {
		t.Fatal(err)
	}
}

func TestChannel(t *testing.T) {
	k1, k2 := pair(t)
	caller, callee := NewChannel(k1, true), NewChannel(k2, false)
	packet := caller.Seal([]byte(`{"a":1}`))
	if _, _, err := caller.Open(packet); err == nil {
		t.Fatal("a packet came back to its sender and was taken")
	}
	bent := append([]byte(nil), packet...)
	bent[len(bent)-1] ^= 1
	if _, _, err := callee.Open(bent); err == nil {
		t.Fatal("a changed packet was taken")
	}
	msgs, confirm, err := callee.Open(packet)
	if err != nil || len(msgs) != 1 || string(msgs[0]) != `{"a":1}` || confirm == nil {
		t.Fatal(msgs, err)
	}
	if again, confirm, err := callee.Open(packet); err != nil || len(again) != 0 || confirm != nil {
		t.Fatal("the same packet counted twice")
	}
	if msgs, confirm, err = caller.Open(confirm); err != nil || len(msgs) != 0 || confirm != nil {
		t.Fatal("a confirmation is no message", msgs, err)
	}
	if msgs, _, err = caller.Open(callee.Seal([]byte("b"))); err != nil || string(msgs[0]) != "b" {
		t.Fatal(msgs, err)
	}
	for n := range 30 {
		_, _, _ = callee.Open(packet[:n]) // does not crash
	}
}

func TestNumbersAreForgotten(t *testing.T) {
	c := NewChannel(nil, true)
	for n := range uint32(3 * maxSeen) {
		if !c.fresh(n + 1) {
			t.Fatal(n)
		}
	}
	if len(c.seen) > 2*maxSeen || c.fresh(1) || c.fresh(3*maxSeen) {
		t.Fatal(len(c.seen))
	}
}

// These packets were made by the calls package of gotd, which talks to the official apps.
func TestOtherImplementation(t *testing.T) {
	key := make([]byte, KeySize)
	for i := range key {
		key[i] = byte(i*7 + 3)
	}
	for _, tc := range []struct {
		packet, want string
		caller       bool // who opens it
	}{
		{"b239356dc625ff133821a306c8cd6895a9d025ce521c0c25e25b6ec08e21922bd1bf1c2fc2ea4991067fb93a162c86", `{"@type":"Candidates"}`, false},
		{"cf7b257d75faf35df55e5390ffa49c4cb111e9f962c5c2b30a864713f0f47815ab6b24ba77b8b34bd4ee001481def7", `{"@type":"MediaState"}`, true},
	} {
		raw, _ := hex.DecodeString(tc.packet)
		msgs, confirm, err := NewChannel(key, tc.caller).Open(raw)
		if err != nil || len(msgs) != 1 || string(msgs[0]) != tc.want || confirm == nil {
			t.Errorf("%q %v", msgs, err)
		}
	}
}
