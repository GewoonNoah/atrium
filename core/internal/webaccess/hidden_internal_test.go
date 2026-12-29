package webaccess

import "testing"

// What agents answered on a computer stays there. An always-on Atrium has no agents, and a browser is
// the only place where it can say something.
func TestHandsfreeIsOnlyHeardFromTheCloud(t *testing.T) {
	t.Parallel()
	for _, typ := range []string{"handsfree.say", "handsfree.job"} {
		if !(&Host{}).hidden(typ) {
			t.Errorf("a computer sends %s", typ)
		}
		if (&Host{AlwaysOn: true}).hidden(typ) {
			t.Errorf("the cloud keeps %s", typ)
		}
	}
}
