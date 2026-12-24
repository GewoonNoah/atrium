package mail

import "testing"

func TestTheProviderBehindADomain(t *testing.T) {
	for mx, want := range map[string]string{
		"smtp.cirrux.co": "imap.cirrux.co", "mx-fallback.cirruxmail.com": "imap.cirrux.co",
		"in1-smtp.messagingengine.com": "imap.fastmail.com", "mx01.mail.icloud.com": "imap.mail.me.com",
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
