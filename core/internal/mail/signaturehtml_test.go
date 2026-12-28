package mail

import (
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/emersion/go-imap/v2"
)

func sentMail(from, subject, page string, logo []byte) string {
	return "From: " + from + "\nTo: ann@example.com\nSubject: " + subject + "\nMessage-ID: <" + subject + "@example.com>\nDate: Mon, 02 Mar 2026 10:00:00 +0100\n" +
		"MIME-Version: 1.0\nContent-Type: multipart/related; boundary=b\n\n--b\nContent-Type: text/html; charset=utf-8\n\n" + page +
		"\n--b\nContent-Type: image/png\nContent-ID: <logo@x>\nContent-Disposition: inline; filename=logo.png\nContent-Transfer-Encoding: base64\n\n" +
		base64.StdEncoding.EncodeToString(logo) + "\n--b--\n"
}

const outlookPage = `<html><body><div>Hello Ann</div>
<div id="Signature" class="x"><div><br></div><p>Kind regards,</p><p style="color:red" onclick="x()"><b>Alex</b></p><script>x()</script>
<img src="cid:logo@x" width="100"><p><a href="https://example.com" target="_blank" rel="noopener">example.com</a></p><div><br></div></div>
<div id="appendonsend"></div><div id="Signature">Somebody else</div></body></html>`

func TestTheSignatureOfASentMail(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	data := logo(t)
	p.deliver(t, "Sent", sentMail("Alex <"+me+">", "One", outlookPage, data), imap.FlagSeen)
	p.deliver(t, "Sent", sentMail("Alex <"+me+">", "Two", `<p>Hi</p><blockquote><div id="Signature">Not mine</div></blockquote>`, data), imap.FlagSeen)
	m := p.add(t, s)
	eventually(t, "the sent mail", func() bool { return s.SignatureFromSent(t.Context(), m.ID) == nil })
	sig, err := s.Signature(t.Context(), m.ID)
	if err != nil || sig.Text != "Kind regards,\n\nAlex\n\nexample.com (https://example.com)" {
		t.Fatalf("%q %v", sig.Text, err)
	}
	for _, not := range []string{"script", "onclick", "cid:", "target", "<br", "Somebody"} {
		if strings.Contains(sig.HTML, not) {
			t.Errorf("%s is in %.500s", not, sig.HTML)
		}
	}
	send := func(text string) string {
		c, err := s.compose(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{Email: "x@example.com"}}, Text: text}, false)
		if err != nil {
			t.Fatal(err)
		}
		got := parse(c.raw)
		if strings.TrimSpace(got.text) != text {
			t.Errorf("the text: %q", got.text)
		}
		if formatted := strings.Contains(got.html, "<b>Alex</b>"); formatted != (len(got.files) == 1) || formatted && !strings.Contains(got.html, "cid:"+got.files[0].CID) {
			t.Errorf("%+v in %s", got.files, got.html)
		}
		return got.html
	}
	if page := send("Hi\n\n" + sig.Full() + "\n\nOn Monday Ann wrote:\n> Hello"); strings.Count(page, "Kind regards,") != 1 || !strings.Contains(page, "<blockquote") || !strings.Contains(page, `style="color:red"`) {
		t.Errorf("an answer: %s", page)
	}
	if page := send("Hi\n\nKind regards,\n\nAl"); strings.Contains(page, "<b>") {
		t.Errorf("changed by hand: %s", page)
	}

	// The same text keeps the formatting, another one does not.
	for text, kept := range map[string]bool{sig.Text: true, "Alex": false} {
		if err = s.SetSignature(t.Context(), m.ID, text); err != nil {
			t.Fatal(err)
		}
		if now, _ := s.Signature(t.Context(), m.ID); (now.HTML != "") != kept {
			t.Errorf("%q: %.80s", text, now.HTML)
		}
		if err = s.SignatureFromSent(t.Context(), m.ID); err != nil {
			t.Fatal(err)
		}
	}
}

func TestASentMailWithoutASignature(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	m := p.add(t, s)
	if err := s.SignatureFromSent(t.Context(), m.ID); err == nil {
		t.Error("there is none")
	}
}

func TestPicturesFromTheInternetComeAlong(t *testing.T) {
	data := logo(t)
	web := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(data) }))
	defer web.Close()
	s := open(t, t.TempDir())
	for _, address := range []string{web.URL + "/logo.png", "http://example.com/logo.png", "https://10.0.0.1/x.png", "https://router.lan/x.png"} {
		if _, err := s.fetchPicture(t.Context(), address); err == nil {
			t.Errorf("%s is not on the internet", address)
		}
	}
	// What cannot be fetched stays as it was, but nothing from the own network goes along.
	page := s.signatureOf(t.Context(), &Message{html: `<div class="gmail_signature">Alex<img src="http://example.com/x.png"><img src="https://10.0.0.1/x.png"></div>`})
	if page != `Alex<img src="http://example.com/x.png"/>` {
		t.Errorf("%s", page)
	}
}

func TestTheNameOfAMailboxWithoutOne(t *testing.T) {
	dir := t.TempDir()
	s := open(t, dir)
	p := startProvider(t, modern...)
	for subject, from := range map[string]string{"A": "Alex Morgan <" + me + ">", "B": "Alex Morgan <" + me + ">", "C": me, "D": "Robot <" + me + ">", "E": "Ann <ann@example.com>"} {
		p.deliver(t, "Sent", plainMail(from, subject, "Hi"), imap.FlagSeen)
	}
	m := p.add(t, s)
	eventually(t, "the sent mail", func() bool {
		var n int
		return s.Refresh(t.Context(), Query{MailboxID: m.ID, Role: RoleSent}) == nil &&
			s.db.r.QueryRow(`SELECT COUNT(*) FROM messages x JOIN folders f ON f.id = x.folder_id WHERE f.role = 'sent'`).Scan(&n) == nil && n == 5
	})
	// As an older version left it: nobody gave the mailbox a name.
	if _, err := s.db.w.Exec(`UPDATE mailboxes SET sender = NULL, name = email`); err != nil {
		t.Fatal(err)
	}
	_ = s.Close()
	d, err := openDB(t.Context(), filepath.Join(dir, "mail.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = d.close() }()
	if b, err := d.mailbox(t.Context(), m.ID); err != nil || b.Sender != "Alex Morgan" {
		t.Errorf("the name from the sent mail: %q %v", b.Sender, err)
	}
}

func TestASignatureFromTheEditor(t *testing.T) {
	s := open(t, t.TempDir())
	p := startProvider(t, modern...)
	m := p.add(t, s)
	src := `src="data:image/png;base64,` + base64.StdEncoding.EncodeToString(logo(t)) + `"`
	edit := func(page string) Signature {
		t.Helper()
		if err := s.EditSignature(t.Context(), m.ID, page); err != nil {
			t.Fatal(err)
		}
		now, err := s.Signature(t.Context(), m.ID)
		if err != nil {
			t.Fatal(err)
		}
		return now
	}
	now := edit(`<div><br></div><div onclick="x()">Alex</div><script>x()</script><img ` + src + ` id="image_0" data-editing-info="{}" alt="Our logo" style="width: 90px; height: auto;"><div><br></div>`)
	if now.Text != "Alex" || now.HTML != `<div>Alex</div><img `+src+` alt="Our logo" style="width: 90px; height: auto;"/>` {
		t.Errorf("%q %s", now.Text, now.HTML)
	}
	if _, pictures := now.Nodes(); len(pictures) != 1 {
		t.Errorf("%d pictures for the page of a web mailbox", len(pictures))
	}

	if now = edit(`<div>Regards,</div><div><br></div><div>Alex</div><div>Studio</div>`); now.Text != "Regards,\n\nAlex\nStudio" {
		t.Errorf("lines: %q", now.Text)
	}

	// Only a picture still has a line that says where it goes.
	if now = edit(`<div><img ` + src + ` alt="Our logo"></div>`); now.Text != "[image: Our logo]" {
		t.Errorf("only a picture: %q", now.Text)
	}
	c, err := s.compose(t.Context(), Outgoing{MailboxID: m.ID, To: []Address{{Email: "x@example.com"}}, Text: "Hi\n\n" + now.Full()}, false)
	if err != nil {
		t.Fatal(err)
	}
	if got := parse(c.raw); len(got.files) != 1 || !strings.Contains(got.html, `<div id="Signature">`) {
		t.Errorf("the mail: %+v %s", got.files, got.html)
	}

	// What does not fit changes nothing.
	large := base64.StdEncoding.EncodeToString(make([]byte, maxPicture+1))
	for _, page := range []string{`<img src="data:image/png;base64,` + large + `">`, `<img src="data:image/webp;base64,AAAA">`, strings.Repeat("a", maxSignature+1)} {
		if err := s.EditSignature(t.Context(), m.ID, page); err == nil {
			t.Errorf("%.40s was taken", page)
		}
	}
	if kept, _ := s.Signature(t.Context(), m.ID); kept.HTML != now.HTML {
		t.Errorf("it changed: %.200s", kept.HTML)
	}
	if now = edit(`<div><br></div>`); now.Full() != "" || now.HTML != "" {
		t.Errorf("an empty one: %+v", now)
	}
}
