package bridges

import "testing"

func TestInviteLinks(t *testing.T) {
	for link, want := range map[string]struct {
		code    string
		channel bool
	}{
		"https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv":           {"AbCdEfGhIjKlMnOpQrStUv", false},
		" chat.whatsapp.com/invite/AbCdEfGhIjKlMnOpQrStUv?mode=ac ":  {"AbCdEfGhIjKlMnOpQrStUv", false},
		"https://www.whatsapp.com/channel/0029Va4K0PZ5a245NkngBA2M/": {"0029Va4K0PZ5a245NkngBA2M", true},
		"https://chat.whatsapp.com.example.org/AbCdEfGhIjKlMnOpQrSt": {},
		"https://wa.me/31612345678":                                  {},
	} {
		code, channel, ok := parseWALink(link)
		if code != want.code || channel != want.channel || ok != (want.code != "") {
			t.Errorf("%q gave %q, channel %v, ok %v", link, code, channel, ok)
		}
	}
	for link, want := range map[string][2]string{
		"https://t.me/+AbCdEfGhIjKlMnOp":        {"AbCdEfGhIjKlMnOp", ""},
		"t.me/joinchat/AbCdEfGhIjKlMnOp":        {"AbCdEfGhIjKlMnOp", ""},
		"tg://join?invite=AbCdEfGhIjKlMnOp":     {"AbCdEfGhIjKlMnOp", ""},
		"https://t.me/durov":                    {"", "durov"},
		"https://t.me/durov/123":                {},
		"https://example.org/+AbCdEfGhIjKlMnOp": {},
	} {
		var private, public string
		if m := tgPrivateLink.FindStringSubmatch(link); m != nil {
			private = m[1]
		}
		if m := tgPublicLink.FindStringSubmatch(link); m != nil {
			public = m[1]
		}
		if private != want[0] || public != want[1] {
			t.Errorf("%q gave %q and %q", link, private, public)
		}
	}
}
