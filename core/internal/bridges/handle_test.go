package bridges

import "testing"

func TestBestHandle(t *testing.T) {
	for _, c := range []struct {
		identifiers []string
		want        string
	}{
		{[]string{"instagram:sanne"}, "sanne"},
		{[]string{"telegram:sanne", "tel:+31612345678"}, "+31612345678"},
		{[]string{"linkedin:ACoAAB12345678"}, ""},
		{[]string{"slack-internal:U0345"}, ""},
		{[]string{"did:plc:abc", "bluesky:bob.example.com"}, "bob.example.com"},
		{nil, ""},
	} {
		if got := bestHandle(c.identifiers); got != c.want {
			t.Errorf("%v: got %q, want %q", c.identifiers, got, c.want)
		}
	}
}
