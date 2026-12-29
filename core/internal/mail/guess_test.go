package mail

import "testing"

func TestTheProviderBehindADomain(t *testing.T) {
	for mx, want := range map[string]string{
		"smtp.cirrux.co": "imap.cirrux.co", "mx-fallback.cirruxmail.com": "imap.cirrux.co",
		"in1-smtp.messagingengine.com": "imap.fastmail.com", "mx01.mail.icloud.com": "imap.mail.me.com",
		"mx.kpnmail.nl": "imap.mailencloud.kpn.com", "mx.notkpnmail.nl": "",
		"smtp.notcirrux.co": "", "cirrux.co.example.com": "", "mail.example.com": "",
	} {
		g, ok := hostedBy(mx)
		if ok != (want != "") || ok && (g.IMAP.Host != want || g.IMAP.Security != SecurityTLS || g.SMTP == nil || g.Provider != ProviderIMAP) {
			t.Errorf("%s: %+v %v", mx, g, ok)
		}
	}
	if g, _ := hostedBy("smtp.cirrux.co"); g.AppPassword == "" {
		t.Error("nothing about the app password")
	}
}

func TestKPNHasNewAndOldServers(t *testing.T) {
	g, err := (&Service{}).Guess(t.Context(), "Someone@KPNmail.nl")
	if err != nil {
		t.Fatal(err)
	}
	if *g.IMAP != (Server{"imap.mailencloud.kpn.com", 993, SecurityTLS}) || *g.SMTP != (Server{"smtp.mailencloud.kpn.com", 587, SecuritySTARTTLS}) {
		t.Errorf("new servers: %+v %+v", g.IMAP, g.SMTP)
	}
	if g.AppPassword == "" || g.PasswordAt == "" {
		t.Error("nothing about the password of its own")
	}
	if g.Old == nil || g.Old.IMAP != (Server{"imap.kpnmail.nl", 993, SecurityTLS}) || g.Old.SMTP != (Server{"smtp.kpnmail.nl", 587, SecuritySTARTTLS}) {
		t.Errorf("old servers: %+v", g.Old)
	}
}
