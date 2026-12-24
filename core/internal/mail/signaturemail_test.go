package mail

import (
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
	"golang.org/x/net/html"
)

// A mail as Outlook on a computer writes it: nothing says where the signature is.
const wordPage = `<html><head><style><!-- /* Font */ p.MsoNormal, div.MsoNormal {margin:0cm; font-size:11.0pt; mso-x:1;} a:link {color:blue} --></style></head>
<body><div class="WordSection1"><p class="MsoNormal">Hello Ann</p><p class="MsoNormal">See you.<o:p></o:p></p>
<p class="MsoNormal">Kind&nbsp;regards,</p><p class="MsoNormal" style="color:red"><b>Alex</b><o:p>&nbsp;</o:p></p>
<p class="MsoNormal"><a href="https://example.com"><img src="cid:logo@x" width="16"></a></p>
<div style="border:none;border-top:solid #E1E1E1 1.0pt"><p class="MsoNormal"><b>From:</b> Ann</p></div><p>Kind regards, Ann</p></div></body></html>`

func TestTheSignatureOfOneMail(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	data := logo(t)
	p.deliver(t, "Sent", sentMail("Alex <"+me+">", "One", wordPage, data), imap.FlagSeen)
	p.deliver(t, "Sent", sentMail("Ann <ann@example.com>", "Two", wordPage, data), imap.FlagSeen)
	m := p.add(t, s)
	ids := map[string]string{}
	eventually(t, "the sent mail", func() bool {
		_ = s.Refresh(t.Context(), Query{MailboxID: m.ID, Role: RoleSent})
		rows, err := s.db.r.Query(`SELECT subject, id FROM messages`)
		if err != nil {
			return false
		}
		defer rows.Close()
		for rows.Next() {
			var subject, id string
			if rows.Scan(&subject, &id) == nil {
				ids[subject] = id
			}
		}
		return rows.Err() == nil && ids["One"] != "" && ids["Two"] != ""
	})
	if err := s.SignatureFromMail(t.Context(), m.ID, ids["One"], "kind regards,"); err != nil {
		t.Fatal(err)
	}
	sig, err := s.Signature(t.Context(), m.ID)
	if err != nil || !strings.HasPrefix(sig.Text, "Kind regards,\n\nAlex") || strings.Contains(sig.HTML, "Ann") || strings.Contains(sig.HTML, "mso") {
		t.Fatalf("%q %v %s", sig.Text, err, sig.HTML)
	}
	// The space between the lines is in the page of the old mail, so it has to come along.
	if strings.Count(sig.HTML, "margin:0cm;font-size:11.0pt") != 3 || !strings.Contains(sig.HTML, "color:red") {
		t.Errorf("the style: %s", sig.HTML)
	}
	nodes, pictures := sig.Nodes()
	raw, _ := json.Marshal(nodes)
	if len(pictures) != 1 || pictures[0].Width != 16 || pictures[0].Link != "https://example.com" || !strings.Contains(string(raw), pictures[0].Line()) || strings.Contains(string(raw), "o:p") || strings.Contains(string(raw), "base64") {
		t.Errorf("for a page: %+v %s", pictures, raw)
	}
	for id, start := range map[string]string{ids["One"]: "Greetings", ids["Two"]: "Kind regards,"} {
		if err := s.SignatureFromMail(t.Context(), m.ID, id, start); err == nil {
			t.Errorf("%s of %s", start, id)
		}
	}
	if err := s.SignatureFromMail(t.Context(), m.ID, ids["One"], ""); err == nil {
		t.Error("that mail does not say where it is")
	}
	for text, want := range map[string]string{"Hi\n\nKind regards,\n": "Hi", "Hi\n\n" + sig.Full(): "Hi", "He wrote Kind regards,": "He wrote Kind regards,"} {
		if got := sig.Unsigned(text); got != want {
			t.Errorf("%q: %q", text, got)
		}
	}
}

func TestTheSignatureOfAMailInAWebMailbox(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	parts := aTalk()
	parts[1]["html"] = `<html><body><div>Yes</div><div id="x_Signature"><p>Kind regards,</p><img data-imagetype="AttachmentByCid" originalsrc="cid:logo" src="data:image/gif;base64,R0lGOD"></div></body></html>`
	missing := false
	s.jobs.publish = func(j Job) {
		answer := map[string]any{"subject": "Stand", "parts": parts}
		if j.Action == JobPictures {
			answer = map[string]any{"pictures": []any{map[string]any{"cid": "logo", "type": "image/png", "data": base64.StdEncoding.EncodeToString(logo(t))}}}
			if missing {
				answer = map[string]any{"pictures": []any{}}
			}
		}
		raw, _ := json.Marshal(answer)
		go func() { _ = s.jobs.Finish(j.ID, raw, "", false) }()
	}
	read := func(key string) (mine, theirs string) {
		t.Helper()
		talk, err := s.Conversation(t.Context(), WebID(box, key), true)
		if err != nil || len(talk) != 3 {
			t.Fatalf("%v %+v", err, talk)
		}
		return talk[1].ID, talk[0].ID
	}
	mine, theirs := read("k1")
	if err := s.SignatureFromMail(t.Context(), box, mine, ""); err != nil {
		t.Fatal(err)
	}
	sig, err := s.Signature(t.Context(), box)
	if _, pictures := sig.Nodes(); err != nil || sig.Text != "Kind regards," || len(pictures) != 1 || strings.Contains(sig.HTML, "originalsrc") {
		t.Errorf("%v %+v", err, sig)
	}
	if err = s.SignatureFromMail(t.Context(), box, theirs, "Can we"); err == nil {
		t.Error("that is of somebody else")
	}
	missing = true
	mine, _ = read("k2")
	if err = s.SignatureFromMail(t.Context(), box, mine, ""); err == nil {
		t.Error("a signature without its logo is not the same one")
	}
}

// Some pages load a conversation in a way that cannot be read. Then there is only what the page shows.
func TestTheSignatureOfWhatThePageShows(t *testing.T) {
	s := open(t, t.TempDir())
	box := webBox(t, s)
	parts := []any{map[string]any{
		"id": "k1", "from": map[string]any{"name": "Ann", "email": "ann@example.com"}, "to": []any{}, "cc": []any{},
		"html": `<div>Hello Ann</div><div>Kind regards,</div><div><b>Alex</b></div>`, "text": "Hello Ann",
	}}
	s.jobs.publish = func(j Job) {
		raw, _ := json.Marshal(map[string]any{"subject": "Stand", "parts": parts})
		go func() { _ = s.jobs.Finish(j.ID, raw, "", false) }()
	}
	// The list of sent mail names who got it, not who sent it.
	if err := s.SignatureFromMail(t.Context(), box, WebID(box, "k1"), "Kind regards"); err != nil {
		t.Fatal(err)
	}
	sig, err := s.Signature(t.Context(), box)
	if err != nil || !strings.HasPrefix(sig.Text, "Kind regards,") || !strings.Contains(sig.HTML, "<b>Alex</b>") {
		t.Errorf("%v %+v", err, sig)
	}
}

func TestOnlyWhatShowsGoesInAPage(t *testing.T) {
	sig := Signature{HTML: `<p style="color:red;background:url(https://x.example/y)" onclick="x()" width="5">Alex</p><form>no</form><svg><a>no</a></svg><span style="display:none">no</span><a href="javascript:x()">site</a><img src="https://x.example/y.png">`}
	nodes, pictures := sig.Nodes()
	raw, _ := json.Marshal(nodes)
	if want := `[["p",{"style":"color:red","width":"5"},"Alex"],["a",{},"site"]]`; string(raw) != want || len(pictures) != 0 {
		t.Errorf("%s", raw)
	}
}

func TestTheOldMailIsNotPartOfASignature(t *testing.T) {
	for page, want := range map[string]string{
		`<div>Hi<br>Kind regards,<br>Alex</div><div id="x_appendonsend"></div><div>Old</div>`:                                            "Kind regards, Alex",
		`<div><div>Hi</div><div><p>Kind regards,</p><p>Alex</p><blockquote>Old</blockquote></div><div>Older</div></div>`:                 "Kind regards, Alex",
		`<div>Hi</div><div><p>Kind regards,</p><div style="border-top:solid red 1pt">Alex</div></div><div class="gmail_quote">Old</div>`: "Kind regards, Alex",
		`<blockquote>Kind regards, Ann</blockquote>`:                                                                                     "",
	} {
		doc, err := html.Parse(strings.NewReader(page))
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		if n := cutSignature(doc, "Kind regards,"); n != nil {
			got = nodeText(n)
		}
		if got != want {
			t.Errorf("%s: %q", page, got)
		}
	}
}
