package mail

import (
	"context"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
	"golang.org/x/net/idna"
)

// What can be said about a message without asking anybody. A warning that is wrong most of the time
// teaches people to ignore warnings, so when in doubt these say nothing.

// Insight is what stands out in one message.
type Insight struct {
	Code     *Code     `json:"code,omitempty"`
	Trackers []Tracker `json:"trackers"`
	Warnings []Warning `json:"warnings"`
	// Known says how many earlier mails there are of this sender, and to this sender.
	Received int `json:"received"`
	Sent     int `json:"sent"`
	// List is how to leave the mailing list, when it is from one.
	List *Leaving `json:"list,omitempty"`
	// Verified says that the own mail server confirmed the domain of the sender. Nil is unknown.
	Verified *bool `json:"verified,omitempty"`
}

// Code is a code to copy.
type Code struct {
	Text string `json:"text"`
}

// Tracker is a picture that only tells the sender that the mail was opened.
type Tracker struct {
	Name  string `json:"name"`
	Host  string `json:"host"`
	Count int    `json:"count"`
}

// The kinds of warning.
const (
	WarnName      = "known_name"    // the name of somebody known with another address
	WarnNameEmail = "name_address"  // the name is an address, and another one
	WarnReplyTo   = "reply_to"      // the answer goes to another domain
	WarnLink      = "link"          // a link that shows another address
	WarnDMARC     = "sender_failed" // the check of the sender failed
	WarnLookalike = "lookalike"     // a domain that looks like another
	WarnFirst     = "first"         // the first mail of this sender

	LevelInfo    = "info"    // good to know
	LevelCaution = "caution" // look twice
)

// Warning is one thing to look at, in calm words.
type Warning struct {
	Kind  string `json:"kind"`
	Level string `json:"level"`
	Text  string `json:"text"`
}

// Glance is Insight without opening a page: for a web mailbox it only looks for a code in the subject and
// the first words, and there the mail stays unread.
func (s *Service) Glance(ctx context.Context, id string) (*Insight, error) {
	box, key, web := SplitWebID(id)
	if !web {
		return s.Insight(ctx, id)
	}
	found, err := s.db.webWith(ctx, `mailbox_id = ? AND key = ?`, box, key)
	if err != nil {
		return nil, err
	}
	if len(found) == 0 {
		return nil, ErrNotFound
	}
	m := found[0]
	m.Text = m.Snippet
	return &Insight{Code: findCode(&m), Trackers: []Tracker{}, Warnings: []Warning{}}, nil
}

// Insight looks at a message.
func (s *Service) Insight(ctx context.Context, id string) (*Insight, error) {
	m, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !m.Web { // the page does not give the headers
		if err = s.db.loadHeaders(ctx, m); err != nil {
			return nil, err
		}
	}
	box, err := s.db.mailbox(ctx, m.MailboxID)
	if err != nil {
		return nil, err
	}
	out := &Insight{Trackers: []Tracker{}, Warnings: []Warning{}}
	page := look(m.html)
	out.Code = findCode(m)
	out.Trackers = page.trackers()
	if m.list != nil {
		l := &Leaving{MessageID: m.ID, MailboxID: m.MailboxID, From: m.From, list: m.list, Way: m.list.way()}
		if l.fill(); l.Way != "" {
			out.List = l
		}
	}
	if strings.EqualFold(m.From.Email, box.Email) && !m.isFake(s.trusted(ctx, m.MailboxID, m.auth)) {
		return out, nil // written by the person
	}
	c := inspector{m: m, page: page, own: box.Email, auth: s.trusted(ctx, m.MailboxID, m.auth)}
	if c.people, err = s.known(ctx); err != nil {
		return nil, err
	}
	if err = s.db.r.QueryRowContext(ctx, `SELECT COUNT(DISTINCT CASE message_id WHEN '' THEN id ELSE message_id END) FROM messages WHERE lower(from_email) = lower(?) AND (date < ? OR date = ? AND id < ?) AND message_id != ?`+withinSQL(ctx, `mailbox_id`),
		m.From.Email, m.Date, m.Date, m.ID, m.messageID).Scan(&out.Received); err != nil {
		return nil, err
	}
	if i := slices.IndexFunc(c.people, func(k Known) bool { return strings.EqualFold(k.Email, m.From.Email) }); i >= 0 {
		out.Sent = c.people[i].Sent
	}
	first := true
	if m.Web {
		if m.From.Email == "" {
			m.From.Name = "" // without an address there is nothing to compare the name with
		}
		n, sure, err := s.webReceived(ctx, m)
		if err != nil {
			return nil, err
		}
		out.Received, first = out.Received+n, sure
	}
	c.received, c.sent = out.Received, out.Sent
	if c.auth != nil && c.auth.DMARC != "" && c.auth.DMARC != "none" {
		ok := c.auth.DMARC == "pass"
		out.Verified = &ok
	}
	out.Warnings = slices.DeleteFunc(c.warnings(), func(w Warning) bool { return w.Kind == WarnFirst && !first })
	return out, nil
}

func (m *Message) isFake(auth *authResult) bool { return auth != nil && auth.DMARC == "fail" }

// --- codes ------------------------------------------------------------------

var (
	webAddress = regexp.MustCompile(`https?://\S+`)
	// certain words say that it is about signing in or confirming.
	certain = regexp.MustCompile(`(?i)(verification|verify|security|login|log-in|sign-?in|access|confirmation|authenti[ck]ation|one[- ]?time|single[- ]use|activation|2fa|two[- ]factor|temporary|pass)[- ]?(code|pin|password|passcode)|passcode|\botp\b|\btan\b[- ]?code|` +
		`(verificatie|beveiligings|inlog|toegangs|bevestigings|controle|aanmeld|activerings|activatie|eenmalige?[- ]?|sms[- ]?|tijdelijke )(code|pincode|wachtwoord)|eenmalige code|` +
		`(bestätigungs|sicherheits|verifizierungs|anmelde|zugangs)code|einmal(code|passwort)|code de (vérification|sécurité|confirmation|connexion)|código de (verificación|seguridad)`)
	// aCode is a code of some kind; notThisCode are the kinds that nobody signs in with.
	aCode       = regexp.MustCompile(`(?i)\b(code|pin|pincode)\b`)
	notThisCode = regexp.MustCompile(`(?i)(discount|promo(tion)?|coupon|voucher|gift|offer|kortings|actie|cadeau|bon|post|zip|country|area|source|qr|bar|dress|booking|boekings|reserverings|reservation|order|bestel|referral|invite|product|rabatt|gutschein|klant|customer|tracking|tracktrace)[- ]?(code|pin)|use code|gebruik (de )?code|met (de )?code|with code`)
	candidate   = regexp.MustCompile(`(?:^|[^\p{L}\p{N}#€$£.,/@_+=-])((?:[A-Z]{1,3}-)?\d{4,8}|\d{3}[ -]\d{3}|\d{4}[ -]\d{4}|[A-Z0-9]{5,10}|[A-Z0-9]{3,5}-[A-Z0-9]{3,5})(?:$|[^\p{L}\p{N}@/_%€$£=-])`)
	// Without a certain word the code has to be right next to the word code.
	isAfter  = regexp.MustCompile(`(?i)^[\s:=-]*(is|lautet|luidt)?[\s:=-]*$`)
	isBefore = regexp.MustCompile(`(?i)^\s+is\s+(your|je|jouw|uw|the|de)\s[^.\n]*$`)
	aYear    = regexp.MustCompile(`^(19|20)\d\d$`)
)

// findCode finds the code to sign in or to confirm something.
func findCode(m *Message) *Code {
	text := m.Subject + "\n" + webAddress.ReplaceAllString(clip(m.Text, 6000), " ")
	sure := certain.MatchString(text)
	if !sure && (m.List || !aCode.MatchString(text)) {
		return nil
	}
	var words [][]int
	for _, w := range slices.Concat(certain.FindAllStringIndex(text, 20), aCode.FindAllStringIndex(text, 20)) {
		from := max(0, w[0]-20)
		if bad := notThisCode.FindStringIndex(text[from:min(len(text), w[1]+1)]); bad == nil {
			words = append(words, w)
		}
	}
	best, bestScore := "", 0
	for at := 0; at < len(text); {
		hit := candidate.FindStringSubmatchIndex(text[at:])
		if hit == nil {
			break
		}
		from, to := at+hit[2], at+hit[3]
		at = to
		code := text[from:to]
		digits := strings.IndexFunc(code, unicode.IsDigit) >= 0
		letters := strings.IndexFunc(code, unicode.IsLetter) >= 0
		if !digits || aYear.MatchString(code) || letters && !sure {
			continue
		}
		score := 0
		for _, w := range words {
			switch {
			case !sure && w[1] <= from && !isAfter.MatchString(text[w[1]:from]), !sure && to <= w[0] && !isBefore.MatchString(text[to:w[0]]):
			case w[1] <= from && from-w[1] <= 160:
				score = max(score, 200-(from-w[1]))
			case to <= w[0] && w[0]-to <= 40:
				score = max(score, 150-(w[0]-to)) // "123456 is your code"
			}
		}
		if score == 0 {
			continue
		}
		start, end := strings.LastIndexByte(text[:from], '\n')+1, strings.IndexByte(text[to:], '\n')
		if end < 0 {
			end = len(text) - to
		}
		if strings.TrimSpace(text[start:from]+text[to:to+end]) == "" {
			score += 100 // alone on its line, as large as they can make it
		}
		if n := len(code); n == 6 || n == 7 && !letters {
			score += 20
		}
		if score > bestScore {
			best, bestScore = code, score
		}
	}
	if best == "" {
		return nil
	}
	if strings.IndexFunc(best, unicode.IsLetter) < 0 {
		best = strings.NewReplacer(" ", "", "-", "").Replace(best) // the groups are only to read it
	}
	return &Code{best}
}

// --- the HTML ---------------------------------------------------------------

type pageLink struct {
	text string
	to   *url.URL
}

type picture struct {
	at   *url.URL
	tiny bool
}

type page struct {
	links    []pageLink
	pictures []picture
}

var tinyStyle = regexp.MustCompile(`(?i)(^|[;\s])((max-)?(width|height)\s*:\s*[01](px)?\s*(!important)?\s*(;|$)|display\s*:\s*none|visibility\s*:\s*hidden)`)

// look reads the links and pictures of a mail.
func look(source string) page {
	var p page
	z := html.NewTokenizer(strings.NewReader(source))
	var open *pageLink
	for {
		switch z.Next() {
		case html.ErrorToken:
			return p
		case html.TextToken:
			if open != nil && len(open.text) < 500 {
				open.text += string(z.Text())
			}
		case html.EndTagToken:
			if t := z.Token(); t.DataAtom == atom.A && open != nil {
				p.links = append(p.links, *open)
				open = nil
			}
		case html.StartTagToken, html.SelfClosingTagToken:
			t := z.Token()
			attr := map[string]string{}
			for _, a := range t.Attr {
				attr[a.Key] = strings.TrimSpace(a.Val)
			}
			switch t.DataAtom {
			case atom.A:
				open = nil
				if u, err := url.Parse(attr["href"]); err == nil && (u.Scheme == "http" || u.Scheme == "https") && len(p.links) < 1000 {
					open = &pageLink{to: unwrap(u)}
				}
			case atom.Img:
				u, err := url.Parse(attr["src"])
				if err != nil || u.Host == "" || len(p.pictures) >= 1000 {
					continue
				}
				small := func(v string) bool { v = strings.TrimSuffix(v, "px"); return v == "0" || v == "1" }
				p.pictures = append(p.pictures, picture{u, small(attr["width"]) && small(attr["height"]) || tinyStyle.MatchString(attr["style"])})
			}
		}
	}
}

// unwrap finds the real address in a link that a mail filter rewrote.
func unwrap(u *url.URL) *url.URL {
	host, q := strings.ToLower(u.Hostname()), u.Query()
	inner := ""
	switch {
	case strings.HasSuffix(host, ".safelinks.protection.outlook.com"):
		inner = q.Get("url")
	case host == "www.google.com" && u.Path == "/url":
		inner = q.Get("q") + q.Get("url")
	case host == "urldefense.com" || host == "urldefense.proofpoint.com":
		if _, rest, ok := strings.Cut(u.Path, "/v3/__"); ok {
			inner, _, _ = strings.Cut(rest, "__")
		}
	}
	if in, err := url.Parse(inner); err == nil && in.Host != "" {
		return in
	}
	return u
}

// The services that companies send mail with, by the site of their pictures.
var trackerSites = map[string]string{
	"list-manage.com": "Mailchimp", "mailchimp.com": "Mailchimp", "mandrillapp.com": "Mailchimp", "sendgrid.net": "SendGrid", "hubspotemail.net": "HubSpot",
	"hubspotlinks.com": "HubSpot", "hs-sites.com": "HubSpot", "hubspot.com": "HubSpot", "mailgun.org": "Mailgun", "klaviyomail.com": "Klaviyo", "klaviyo.com": "Klaviyo",
	"sendibt1.com": "Brevo", "sendibt2.com": "Brevo", "sendibt3.com": "Brevo", "sendibm1.com": "Brevo", "sendinblue.com": "Brevo", "brevo.com": "Brevo",
	"createsend.com": "Campaign Monitor", "cmail19.com": "Campaign Monitor", "cmail20.com": "Campaign Monitor", "createsend1.com": "Campaign Monitor",
	"rs6.net": "Constant Contact", "constantcontact.com": "Constant Contact", "exct.net": "Salesforce", "exacttarget.com": "Salesforce", "salesforce.com": "Salesforce", "pardot.com": "Salesforce",
	"mktoresp.com": "Marketo", "marketo.com": "Marketo", "mjt.lu": "Mailjet", "mailjet.com": "Mailjet", "pstmrk.it": "Postmark", "awstrack.me": "Amazon SES",
	"google-analytics.com": "Google Analytics", "doubleclick.net": "Google", "facebook.com": "Facebook", "linkedin.com": "LinkedIn",
	"activehosted.com": "ActiveCampaign", "activecampaign.com": "ActiveCampaign", "emltrk.com": "Litmus", "litmus.com": "Litmus",
	"mailtrack.io": "Mailtrack", "yesware.com": "Yesware", "superhuman.com": "Superhuman", "getnotify.com": "GetNotify", "bananatag.com": "Staffbase", "mailfoogae.appspot.com": "Streak", "streak.com": "Streak",
	"outreach.io": "Outreach", "salesloft.com": "Salesloft", "intercom-mail.com": "Intercom", "customeriomail.com": "Customer.io", "customer.io": "Customer.io", "braze.com": "Braze", "iterable.com": "Iterable",
	"mailerlite.com": "MailerLite", "mlsend.com": "MailerLite", "getresponse.com": "GetResponse", "substack.com": "Substack", "beehiiv.com": "beehiiv", "convertkit-mail.com": "Kit", "convertkit-mail2.com": "Kit",
	"laposta.nl": "Laposta", "copernica.nl": "Copernica", "copernica.com": "Copernica", "spotler.com": "Spotler", "mailplus.nl": "Spotler", "e-ngine.nl": "e-Ngine", "tripolis.com": "Tripolis",
	"sparkpostmail.com": "SparkPost", "zohocampaigns.com": "Zoho", "omnisend.com": "Omnisend", "mailblue.nl": "ActiveCampaign",
}

// trackerPaths are for services that work under the name of the sender.
var trackerPaths = []struct{ part, name string }{
	{"/wf/open", "SendGrid"}, {"/track/open.php", "Mailchimp"}, {"/e3t/", "HubSpot"}, {"/e2t/", "HubSpot"}, {"/mk/op/", "Brevo"}, {"/open.aspx", "Salesforce"}, {"/trk?t=", "Marketo"},
	{"/e/o/", "Customer.io"}, {"/lt.php", "ActiveCampaign"}, {"/oo/", "Mailjet"},
}

func (p page) trackers() []Tracker {
	out := []Tracker{}
	for _, i := range p.pictures {
		host := strings.ToLower(i.at.Hostname())
		name, where := "", strings.ToLower(i.at.Path)
		if i.at.RawQuery != "" {
			where += "?" + strings.ToLower(i.at.RawQuery)
		}
		for _, t := range trackerPaths {
			if strings.Contains(where, t.part) {
				name = t.name
				break
			}
		}
		if name == "" && !i.tiny {
			continue // an ordinary picture, also when a mail service hosts it
		}
		if name == "" {
			name = trackerSites[host]
		}
		if name == "" {
			name = trackerSites[site(host)]
		}
		if name == "" {
			name = site(host)
		}
		if at := slices.IndexFunc(out, func(t Tracker) bool { return t.Host == host && t.Name == name }); at >= 0 {
			out[at].Count++
		} else {
			out = append(out, Tracker{name, host, 1})
		}
	}
	return out
}

// --- warnings ---------------------------------------------------------------

type inspector struct {
	m              *Message
	page           page
	own            string
	auth           *authResult
	people         []Known
	received, sent int
}

// verified says that the own server confirmed the domain in the address of the sender.
func (c inspector) verified() bool {
	if c.auth == nil {
		return false
	}
	from := site(domainOf(c.m.From.Email))
	return c.auth.DMARC == "pass" || slices.ContainsFunc(c.auth.Pass, func(d string) bool { return site(d) == from })
}

// familiar is somebody the person wrote to, or who has been writing for a while.
func (c inspector) familiar() bool { return c.sent > 0 || c.received >= 5 }

func (c inspector) warnings() []Warning {
	out := []Warning{}
	add := func(kind, level, text string, args ...any) {
		out = append(out, Warning{kind, level, fmt.Sprintf(text, args...)})
	}
	from := c.m.From
	domain := domainOf(from.Email)

	if c.auth != nil && c.auth.DMARC == "fail" && !c.m.List {
		add(WarnDMARC, LevelCaution, "Your mail server could not confirm that this mail is really from %s. That also happens with forwarded mail. If it asks for something, check it in another way first.", domain)
	}
	if like := c.lookalike(domain); like != "" {
		add(WarnLookalike, LevelCaution, "The sender uses %s, which looks like %s but is another domain.", shownDomain(domain), like)
	}
	switch other := addressIn(from.Name); {
	case other != "" && site(domainOf(other)) != site(domain):
		add(WarnNameEmail, LevelCaution, "The name of the sender is %s, but the mail comes from %s.", other, from.Email)
	case other == "" && !c.familiar() && !c.m.List && !robots.MatchString(from.Email):
		if k := c.sameName(); k != nil {
			add(WarnName, LevelCaution, "%s normally writes from %s. This mail comes from another address: %s.", k.Name, k.Email, from.Email)
		}
	}
	if r := c.replyTo(); r != "" {
		level := LevelInfo
		if freeMail.MatchString(domainOf(r)) && !freeMail.MatchString(domain) && !c.familiar() && !robots.MatchString(from.Email) && !c.form() {
			level = LevelCaution // a company that wants its answers at a free address
		}
		add(WarnReplyTo, level, "Your answer goes to %s, which is another address than that of the sender.", r)
	}
	if shown, real := c.falseLink(); shown != "" {
		add(WarnLink, LevelCaution, "A link shows %s but opens %s.", shown, real)
	}
	if !slices.ContainsFunc(out, func(w Warning) bool { return w.Kind == WarnLookalike }) {
		for _, l := range c.page.links {
			host := strings.ToLower(l.to.Hostname())
			if like := c.lookalike(host); like != "" {
				add(WarnLookalike, LevelCaution, "A link opens %s, which looks like %s but is another domain.", shownDomain(host), like)
				break
			}
		}
	}
	if c.received == 0 && c.sent == 0 && !c.m.List && !c.m.auto {
		add(WarnFirst, LevelInfo, "This is the first mail from %s on this computer.", from.Email)
	}
	return out
}

var anAddress = regexp.MustCompile(`[^\s<>"'(),;:]+@[^\s<>"'(),;:]+\.[\p{L}]{2,}`)

func addressIn(name string) string { return anAddress.FindString(name) }

var spaced = regexp.MustCompile(`[^\p{L}\p{N}]+`)

func bareName(name string) string {
	name, _, _ = strings.Cut(name, "(")
	return strings.TrimSpace(spaced.ReplaceAllString(strings.ToLower(name), " "))
}

// sameName finds somebody else with the name of the sender. A first name only is too little, and
// two addresses at one organisation are normal.
func (c inspector) sameName() *Known {
	name := bareName(c.m.From.Name)
	if !strings.Contains(name, " ") || len(name) < 6 {
		return nil
	}
	for i := range c.people {
		k := &c.people[i]
		if (k.Sent > 0 || k.Received >= 3) && !strings.EqualFold(k.Email, c.m.From.Email) && bareName(k.Name) == name {
			if site(domainOf(k.Email)) == site(domainOf(c.m.From.Email)) && !freeMail.MatchString(domainOf(k.Email)) {
				return nil
			}
			return k
		}
	}
	return nil
}

// freeMail are the domains where everybody can have an address. The app has the same list in
// lib/mailPeople.ts, which a test there checks.
var freeMail = regexp.MustCompile(`^((gmail|googlemail|icloud|me|mac|aol|msn|mail|zoho|fastmail|proton|protonmail)\.(com|me)|(outlook|hotmail|live|yahoo|ymail|gmx|web|yandex)(\.[a-z]+)+|(ziggo|kpnmail|kpnplanet|planet|hetnet|xs4all|solcon|home|casema|upcmail|telfort|tele2)\.nl|(t-online|freenet)\.de|(orange|free|wanadoo|laposte|sfr)\.fr)$`)

// form says that a website sent this for one of its visitors.
func (c inspector) form() bool {
	local, _, _ := strings.Cut(strings.ToLower(c.m.From.Email), "@")
	return slices.Contains([]string{"wordpress", "website", "web", "form", "forms", "contact", "contactform", "info", "www-data"}, local)
}

func (c inspector) replyTo() string {
	if c.m.List {
		return "" // newsletters do this all the time
	}
	for _, a := range c.m.ReplyTo {
		if site(domainOf(a.Email)) == site(domainOf(c.m.From.Email)) || strings.EqualFold(a.Email, c.own) ||
			slices.ContainsFunc(c.people, func(k Known) bool { return k.Sent > 0 && strings.EqualFold(k.Email, a.Email) }) {
			continue
		}
		return a.Email
	}
	return ""
}

var shownHost = regexp.MustCompile(`(?i)^(?:https?://)?((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}]{2,})(?::\d+)?(?:[/?#]\S*)?$`)

// falseLink finds a link whose text is the address of another site.
func (c inspector) falseLink() (shown, real string) {
	hosts := map[string]int{}
	for _, l := range c.page.links {
		hosts[site(l.to.Hostname())]++
	}
	own := site(domainOf(c.m.From.Email))
	for _, l := range c.page.links {
		text := strings.TrimSpace(spaces.ReplaceAllString(l.text, " "))
		found := shownHost.FindStringSubmatch(text)
		if found == nil {
			continue
		}
		says, goes := site(asciiHost(found[1])), site(l.to.Hostname())
		if says == goes || !realTop(says) {
			continue
		}
		// A mail service counts clicks by sending every link through its own address. That is
		// normal in a newsletter, and for a sender who is who they say they are.
		if says == own && c.verified() || trackerSites[goes] != "" && (c.m.List || c.verified()) {
			continue
		}
		if c.m.List && len(c.page.links) >= 3 && hosts[goes]*2 > len(c.page.links) {
			continue
		}
		// A sender that is known, linking through its own site.
		if goes == own && c.familiar() {
			continue
		}
		return strings.ToLower(found[1]), shownDomain(strings.ToLower(l.to.Hostname()))
	}
	return "", ""
}

// fileEnds are ends of file names that are also a top level domain.
var fileEnds = []string{"zip", "mov", "md", "py", "sh", "rs", "pl", "ps", "ai"}

// realTop leaves out text that only looks like a domain, such as "report.pdf" or "Node.js".
func realTop(host string) bool {
	top := host[strings.LastIndexByte(host, '.')+1:]
	if slices.Contains(fileEnds, top) {
		return false
	}
	return isTop(top)
}

func asciiHost(host string) string {
	if a, err := idna.Lookup.ToASCII(host); err == nil {
		return a
	}
	return strings.ToLower(host)
}

// shownDomain shows a domain in the letters it has, together with what it really is.
func shownDomain(host string) string {
	if u, err := idna.ToUnicode(host); err == nil && u != host {
		return u + " (" + host + ")"
	}
	return host
}
