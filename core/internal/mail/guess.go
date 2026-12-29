package mail

import (
	"context"
	"net"
	"strings"
	"time"
)

// Guess is what an email address says about the mailbox behind it.
type Guess struct {
	Provider string  `json:"provider"`
	IMAP     *Server `json:"imap,omitempty"`
	SMTP     *Server `json:"smtp,omitempty"`
	// AppPassword is the page that tells how to make an app password, for a provider that does not
	// take the normal password in a mail program.
	AppPassword string `json:"app_password,omitempty"`
	// PasswordAt is where on that page it is, when the page does not show it at once.
	PasswordAt string `json:"password_at,omitempty"`
	// Old has the servers that some mailboxes of the provider are still on, with the normal password.
	// The address does not tell which ones.
	Old *OldServers `json:"old,omitempty"`
	// Elsewhere is a server that the DNS names and that is of another domain than the address. The
	// answer of the DNS can be forged, and that server gets the password.
	Elsewhere string `json:"elsewhere,omitempty"`
}

// OldServers are the servers of a provider that is moving its mailboxes to other ones.
type OldServers struct {
	IMAP Server `json:"imap"`
	SMTP Server `json:"smtp"`
}

func servers(in string, out string, port int, security string) Guess {
	return Guess{Provider: ProviderIMAP, IMAP: &Server{in, 993, SecurityTLS}, SMTP: &Server{out, port, security}}
}

// The providers people here use, that let other programs in with a password.
var knownDomains = map[string]Guess{
	"icloud.com":   servers("imap.mail.me.com", "smtp.mail.me.com", 587, SecuritySTARTTLS),
	"me.com":       servers("imap.mail.me.com", "smtp.mail.me.com", 587, SecuritySTARTTLS),
	"mac.com":      servers("imap.mail.me.com", "smtp.mail.me.com", 587, SecuritySTARTTLS),
	"yahoo.com":    servers("imap.mail.yahoo.com", "smtp.mail.yahoo.com", 465, SecurityTLS),
	"aol.com":      servers("imap.aol.com", "smtp.aol.com", 465, SecurityTLS),
	"gmx.net":      servers("imap.gmx.net", "mail.gmx.net", 465, SecurityTLS),
	"web.de":       servers("imap.web.de", "smtp.web.de", 587, SecuritySTARTTLS),
	"fastmail.com": servers("imap.fastmail.com", "smtp.fastmail.com", 465, SecurityTLS),
	"kpnmail.nl":   kpn,
}

// kpn moves its mailboxes to KPN Mail en Cloud, where everybody who came after 26 October 2026 is.
var kpn = Guess{
	Provider:    ProviderIMAP,
	IMAP:        &Server{"imap.mailencloud.kpn.com", 993, SecurityTLS},
	SMTP:        &Server{"smtp.mailencloud.kpn.com", 587, SecuritySTARTTLS},
	AppPassword: "https://instellingen.mailencloud.kpn.com",
	PasswordAt:  "Beheer mailbox, Geavanceerde instellingen, IMAP/SMTP-wachtwoord instellen",
	Old: &OldServers{
		IMAP: Server{"imap.kpnmail.nl", 993, SecurityTLS},
		SMTP: Server{"smtp.kpnmail.nl", 587, SecuritySTARTTLS},
	},
}

// hosts are providers that also handle the mail of domains of other people, by the names of their
// servers for incoming mail (MX). The servers to sign in to are fixed here and never come from the DNS,
// so that nobody who can change an answer of it gets the password.
var hosts = []struct {
	mx    []string
	guess Guess
}{
	{[]string{".cirrux.co", ".cirruxmail.com"}, withAppPassword(servers("imap.cirrux.co", "smtp.cirrux.co", 465, SecurityTLS), "https://cirrux.co/help/setup")},
	{[]string{".messagingengine.com"}, knownDomains["fastmail.com"]},
	{[]string{".mail.icloud.com"}, knownDomains["icloud.com"]},
	{[]string{".kpnmail.nl"}, kpn}, // also planet.nl, hetnet.nl, kpnplanet.nl, xs4all.nl and telfort.nl
}

func withAppPassword(g Guess, page string) Guess {
	g.AppPassword = page
	return g
}

// hostedBy gives the provider behind a server for incoming mail.
func hostedBy(mx string) (Guess, bool) {
	for _, h := range hosts {
		for _, end := range h.mx {
			if strings.HasSuffix(mx, end) {
				return h.guess, true
			}
		}
	}
	return Guess{}, false
}

// canSignIn says whether people can sign in at Microsoft with their browser.
func (s *Service) canSignIn(ctx context.Context) bool {
	app, err := s.MicrosoftApp(ctx)
	return err == nil && app.ClientID != "" && !s.demo
}

// Guess looks at the address, and then asks the DNS who handles mail for its domain. The address
// itself is sent nowhere.
func (s *Service) Guess(ctx context.Context, email string) (*Guess, error) {
	email, err := cleanAddress(email)
	if err != nil {
		return nil, err
	}
	domain := strings.ToLower(email[strings.LastIndexByte(email, '@')+1:])
	switch domain {
	case "gmail.com", "googlemail.com":
		return &Guess{Provider: ProviderGmail}, nil
	case "outlook.com", "hotmail.com", "live.com", "live.nl", "hotmail.nl", "outlook.nl", "msn.com":
		if s.canSignIn(ctx) {
			return &Guess{Provider: ProviderMicrosoft}, nil
		}
		return &Guess{Provider: ProviderOutlookLive}, nil
	}
	if g, ok := knownDomains[domain]; ok {
		return &g, nil
	}
	if s.demo {
		return &Guess{Provider: ProviderIMAP}, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	mx, _ := net.DefaultResolver.LookupMX(ctx, domain)
	for _, r := range mx {
		switch host := strings.ToLower(strings.TrimSuffix(r.Host, ".")); {
		case strings.HasSuffix(host, ".google.com"), strings.HasSuffix(host, ".googlemail.com"):
			return &Guess{Provider: ProviderGmail}, nil
		case strings.HasSuffix(host, ".mail.protection.outlook.com"), strings.HasSuffix(host, ".mx.microsoft"):
			if s.canSignIn(ctx) {
				return &Guess{Provider: ProviderMicrosoft}, nil
			}
			return &Guess{Provider: ProviderOutlook}, nil
		default:
			if g, ok := hostedBy(host); ok {
				return &g, nil
			}
		}
	}
	g := &Guess{Provider: ProviderIMAP}
	if _, srv, err := net.DefaultResolver.LookupSRV(ctx, "imaps", "tcp", domain); err == nil && len(srv) > 0 && srv[0].Target != "." {
		g.IMAP = &Server{strings.TrimSuffix(srv[0].Target, "."), int(srv[0].Port), SecurityTLS}
	}
	if _, srv, err := net.DefaultResolver.LookupSRV(ctx, "submissions", "tcp", domain); err == nil && len(srv) > 0 && srv[0].Target != "." {
		g.SMTP = &Server{strings.TrimSuffix(srv[0].Target, "."), int(srv[0].Port), SecurityTLS}
	} else if _, srv, err = net.DefaultResolver.LookupSRV(ctx, "submission", "tcp", domain); err == nil && len(srv) > 0 && srv[0].Target != "." {
		g.SMTP = &Server{strings.TrimSuffix(srv[0].Target, "."), int(srv[0].Port), SecuritySTARTTLS}
	}
	for _, server := range []*Server{g.IMAP, g.SMTP} {
		if server != nil && g.Elsewhere == "" {
			g.Elsewhere = elsewhere(domain, server.Host)
		}
	}
	return g, nil
}

// elsewhere gives the host when it is not of the same organisation as the domain.
func elsewhere(domain, host string) string {
	if site(host) == site(domain) {
		return ""
	}
	return strings.ToLower(host)
}
