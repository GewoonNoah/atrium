package mail

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"mime/quotedprintable"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/emersion/go-message"
	"github.com/emersion/go-message/charset"
	gomail "github.com/emersion/go-message/mail"

	"github.com/IAMichan/atrium/core/internal/ical"
)

const (
	maxText  = 2 << 20 // of the text or the HTML of one message
	maxParts = 500
	maxDepth = 20
)

var words = &mime.WordDecoder{CharsetReader: charset.Reader}

// parsed is what a downloaded message holds.
type parsed struct {
	text, html string
	files      []Attachment
	refs       []string
	calendar   []byte // the first calendar file, for a mail that says nothing itself
}

// parse reads a whole message. Mail is full of mistakes, so it takes what it can and never fails.
func parse(raw []byte) parsed {
	var out parsed
	// Some servers leave the line above the headers that separates messages in a mailbox file.
	if line, rest, ok := bytes.Cut(raw, []byte("\n")); ok && bytes.HasPrefix(bytes.TrimPrefix(line, []byte(">")), []byte("From ")) {
		raw = rest
	}
	e, err := message.Read(bytes.NewReader(raw))
	if e == nil || err != nil && !message.IsUnknownCharset(err) && !message.IsUnknownEncoding(err) {
		out.text = clean(string(raw[:min(len(raw), maxText)]))
		return out
	}
	h := gomail.Header{Header: e.Header}
	out.refs, _ = h.MsgIDList("References")
	left := maxParts
	out.walk(e, nil, 0, &left, false)
	return out
}

// walk reads a part and what is in it. version says that it is one of several versions of the same.
func (p *parsed) walk(e *message.Entity, at []int, depth int, left *int, version bool) {
	*left--
	if *left < 0 || depth > maxDepth {
		return
	}
	kind, params := headerParams(e.Header.Get("Content-Type"))
	_, _, wrong := e.Header.ContentType()
	if wrong != nil && strings.HasPrefix(kind, "multipart/") {
		// Again without the mistake, or its parts are not found.
		h := e.Header
		h.SetContentType(kind, map[string]string{"boundary": params["boundary"]})
		if again, _ := message.New(h, e.Body); again != nil {
			e = again
		}
	}
	if mr := e.MultipartReader(); mr != nil {
		version = version || kind == "multipart/alternative"
		for i := 1; ; i++ {
			child, err := mr.NextPart()
			if child == nil || err != nil && !message.IsUnknownCharset(err) && !message.IsUnknownEncoding(err) {
				return
			}
			p.walk(child, append(at[:len(at):len(at)], i), depth+1, left, version)
			if *left < 0 {
				return
			}
		}
	}
	if len(at) == 0 {
		at = []int{1}
	}
	disposition, dparams := headerParams(e.Header.Get("Content-Disposition"))
	name := fileName(dparams, params)
	if p.isText(kind, disposition, name) {
		b, _ := io.ReadAll(io.LimitReader(e.Body, maxText))
		text := string(b)
		if wrong != nil {
			text = decodeText(b, "", params["charset"])
		}
		if kind != "text/html" && strings.EqualFold(params["format"], "flowed") {
			text = unflow(text, strings.EqualFold(params["delsp"], "yes"))
		}
		p.addText(kind, text, version)
		return
	}
	a := attachment(at, kind, disposition, name, e.Header.Get("Content-Id"), 0)
	if p.calendar == nil && calendarFile([]Attachment{a}) != nil {
		p.calendar, _ = io.ReadAll(io.LimitReader(e.Body, ical.MaxSize))
		a.Size = int64(len(p.calendar))
	}
	rest, _ := io.Copy(io.Discard, e.Body)
	a.Size += rest
	p.files = append(p.files, a)
}

func (p *parsed) isText(kind, disposition, name string) bool {
	return (kind == "text/plain" || kind == "text/html" || kind == "") && disposition != "attachment" && name == ""
}

// addText adds a part with text. Parts that are no versions of the same belong together, so of a mail
// in plain text with a note in HTML below it, both the text and the page have both.
func (p *parsed) addText(kind, text string, version bool) {
	text = strings.ToValidUTF8(readable(text), "�")
	if kind == "text/html" {
		if !version && p.text != "" && strings.TrimSpace(text) != "" {
			if p.html == "" {
				p.html = textPage(p.text)
			}
			p.text += "\n" + htmlText(text)
		}
		p.html += text
		return
	}
	text = clean(text)
	if !version && p.html != "" && text != "" {
		if p.text == "" {
			p.text = htmlText(p.html)
		}
		p.html += textPage(text)
	}
	if p.text != "" {
		p.text += "\n"
	}
	p.text += text
}

func attachment(at []int, kind, disposition, name, cid string, size int64) Attachment {
	a := Attachment{Part: partName(at), Name: name, Type: strings.ToLower(kind), Size: size, CID: strings.Trim(cid, "<> ")}
	if a.Type == "" {
		a.Type = "application/octet-stream"
	}
	// A picture in the text: it has an id and is not offered as a file.
	a.Inline = a.CID != "" && disposition != "attachment" && strings.HasPrefix(a.Type, "image/")
	if a.Name == "" {
		a.Name = "file"
		if a.Type == "message/rfc822" {
			a.Name = "message.eml"
		} else if ext, _ := mime.ExtensionsByType(a.Type); len(ext) > 0 {
			a.Name += ext[0]
		}
	}
	return a
}

// decodeName picks a file name and takes away what could make it a path or hide its end.
func decodeName(names ...string) string {
	for _, n := range names {
		if d, err := words.DecodeHeader(n); err == nil {
			n = d
		}
		n = readable(n)
		n = path.Base(strings.ReplaceAll(n, `\`, "/"))
		n = strings.Map(func(r rune) rune {
			if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || strings.ContainsRune(`<>:"|?*`, r) {
				return -1
			}
			return r
		}, strings.ToValidUTF8(n, ""))
		if n = strings.Trim(n, ". "); n != "" {
			return clip(n, 150)
		}
	}
	return ""
}

func partName(at []int) string {
	s := make([]string, len(at))
	for i, n := range at {
		s[i] = strconv.Itoa(n)
	}
	return strings.Join(s, ".")
}

func partPath(name string) []int {
	var out []int
	for s := range strings.SplitSeq(name, ".") {
		n, err := strconv.Atoi(s)
		if err != nil || n < 1 {
			return nil
		}
		out = append(out, n)
	}
	return out
}

// decodePart undoes the transfer encoding of a part.
func decodePart(raw []byte, encoding string) ([]byte, error) {
	switch strings.ToLower(encoding) {
	case "base64":
		// Line ends are skipped by the decoder; other rubbish is not.
		out := make([]byte, base64.StdEncoding.DecodedLen(len(raw)))
		n, err := base64.StdEncoding.Decode(out, bytes.TrimSpace(raw))
		if err != nil && n == 0 {
			return nil, fmt.Errorf("this file is damaged: %w", err)
		}
		return out[:n], nil
	case "quoted-printable":
		return io.ReadAll(quotedprintable.NewReader(bytes.NewReader(raw)))
	}
	return raw, nil
}

func decodeText(raw []byte, encoding, set string) string {
	b, err := decodePart(raw, encoding)
	if err != nil {
		return ""
	}
	if set != "" {
		if r, err := charset.Reader(set, bytes.NewReader(b)); err == nil {
			if u, err := io.ReadAll(r); err == nil {
				b = u
			}
		}
	}
	return string(b)
}

var blankLines = regexp.MustCompile(`\n{3,}`)

func clean(text string) string {
	text = strings.ReplaceAll(strings.ToValidUTF8(text, "�"), "\r\n", "\n")
	text = strings.Map(func(r rune) rune {
		if r == 0 {
			return -1
		}
		return r
	}, text)
	return strings.TrimSpace(blankLines.ReplaceAllString(text, "\n\n"))
}

// exchangeNote is what Exchange puts above every invitation that a program reads with IMAP: a link to
// its own page, and how to get the calendar file.
var exchangeNote = regexp.MustCompile(`(?s)^\s*Microsoft Outlook Web Access:\s+https?://[^\s/]+/owa/.*?/options/popandimap[^\n]*`)

// snippet is the first bit of what somebody wrote, without what they quote.
func snippet(text string) string {
	text = exchangeNote.ReplaceAllString(text, "")
	var b strings.Builder
	for line := range strings.SplitSeq(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, ">") || strings.Trim(line, "-_=*") == "" {
			continue
		}
		b.WriteString(line)
		b.WriteByte(' ')
		if b.Len() > 400 {
			break
		}
	}
	return clip(strings.Join(strings.FieldsFunc(b.String(), func(r rune) bool {
		return unicode.IsSpace(r) || unicode.Is(unicode.Cf, r) || r == '\u034f'
	}), " "), 160)
}

func addresses(list []Address) []*gomail.Address {
	out := make([]*gomail.Address, len(list))
	for i, a := range list {
		out[i] = &gomail.Address{Name: a.Name, Address: a.Email}
	}
	return out
}

// oneLine keeps a header on one line, whatever is typed or passed in.
func oneLine(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s))
}

// build makes the message to send. Bcc is left out: the server gets those addresses separately.
// A draft keeps it, or it would be lost.
func build(from Address, out Outgoing, inReplyTo string, refs []string, files []OutputFile, draft bool) ([]byte, error) {
	var h gomail.Header
	h.SetDate(time.Now())
	h.SetAddressList("From", addresses([]Address{from}))
	h.SetAddressList("To", addresses(out.To))
	if len(out.Cc) > 0 {
		h.SetAddressList("Cc", addresses(out.Cc))
	}
	if draft && len(out.Bcc) > 0 {
		h.SetAddressList("Bcc", addresses(out.Bcc))
	}
	h.SetSubject(oneLine(out.Subject))
	domain := from.Email[strings.LastIndexByte(from.Email, '@')+1:]
	if err := h.GenerateMessageIDWithHostname(domain); err != nil {
		return nil, err
	}
	if inReplyTo != "" {
		h.SetMsgIDList("In-Reply-To", []string{inReplyTo})
		// Those of a draft that is saved again have it at the end already.
		refs = slices.DeleteFunc(slices.Clone(refs), func(id string) bool { return id == inReplyTo })
		h.SetMsgIDList("References", append(refs, inReplyTo))
	}
	var buf bytes.Buffer
	w, err := gomail.CreateWriter(&buf, h)
	if err != nil {
		return nil, err
	}
	alt, err := w.CreateInline()
	if err != nil {
		return nil, err
	}
	if err = writeText(alt.CreatePart, "text/plain", out.Text); err != nil {
		return nil, err
	}
	page, pictures := "", []inlinePicture(nil)
	if out.HTML != "" {
		if page, pictures, err = writtenHTML(out.HTML, domain); err != nil {
			return nil, err
		}
	} else {
		page, pictures = textHTML(out.Text, out.signature, domain)
	}
	if len(pictures) > 0 {
		err = writeRelated(alt, page, pictures)
	} else {
		err = writeText(alt.CreatePart, "text/html", page)
	}
	if err != nil {
		return nil, err
	}
	if out.calendar != nil {
		// Next to the text and not as a file: calendars only look there (RFC 6047).
		var ih gomail.InlineHeader
		ih.SetContentType("text/calendar", map[string]string{"charset": "utf-8", "method": "REPLY"})
		ih.Set("Content-Transfer-Encoding", "quoted-printable")
		pw, err := alt.CreatePart(ih)
		if err != nil {
			return nil, err
		}
		if _, err = pw.Write(out.calendar); err != nil {
			return nil, err
		}
		if err = pw.Close(); err != nil {
			return nil, err
		}
	}
	if err = alt.Close(); err != nil {
		return nil, err
	}
	for _, f := range files {
		name := decodeName(f.Name)
		if name == "" {
			name = "file"
		}
		kind, _, err := mime.ParseMediaType(f.Type)
		// A message as an attachment may not be base64, so it goes as a plain file.
		if err != nil || strings.HasPrefix(kind, "message/") || strings.HasPrefix(kind, "multipart/") {
			kind = "application/octet-stream"
		}
		var ah gomail.AttachmentHeader
		ah.SetContentType(kind, nil)
		ah.SetFilename(name)
		ah.Set("Content-Transfer-Encoding", "base64")
		pw, err := w.CreateAttachment(ah)
		if err != nil {
			return nil, err
		}
		if _, err = pw.Write(f.Data); err != nil {
			return nil, err
		}
		if err = pw.Close(); err != nil {
			return nil, err
		}
	}
	if err = w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func writeText(create func(gomail.InlineHeader) (io.WriteCloser, error), kind, text string) error {
	var h gomail.InlineHeader
	h.SetContentType(kind, map[string]string{"charset": "utf-8"})
	h.Set("Content-Transfer-Encoding", "quoted-printable")
	w, err := create(h)
	if err != nil {
		return err
	}
	if _, err = io.WriteString(w, strings.ReplaceAll(text, "\r\n", "\n")); err != nil {
		return err
	}
	return w.Close()
}

// inlinePicture is a picture in the HTML of a mail that is sent.
type inlinePicture struct {
	cid, name, kind string
	data            []byte
}

// writeRelated writes the HTML together with the pictures in it. As files next to the mail, some
// programs would show them twice.
func writeRelated(alt *gomail.InlineWriter, page string, pictures []inlinePicture) error {
	var h gomail.InlineHeader
	h.SetContentType("multipart/related", map[string]string{"type": "text/html"})
	part, err := alt.CreatePart(h)
	if err != nil {
		return err
	}
	related, ok := part.(*message.Writer)
	if !ok {
		return errors.New("the picture of the signature could not be added")
	}
	if err = writeText(func(h gomail.InlineHeader) (io.WriteCloser, error) { return related.CreatePart(h.Header) }, "text/html", page); err != nil {
		return err
	}
	for _, p := range pictures {
		var ph message.Header
		ph.SetContentType(p.kind, map[string]string{"name": p.name})
		ph.SetContentDisposition("inline", map[string]string{"filename": p.name + "." + strings.TrimPrefix(p.kind, "image/")})
		ph.Set("Content-Id", "<"+p.cid+">")
		ph.Set("Content-Transfer-Encoding", "base64")
		pw, err := related.CreatePart(ph)
		if err != nil {
			return err
		}
		if _, err = pw.Write(p.data); err != nil {
			return err
		}
		if err = pw.Close(); err != nil {
			return err
		}
	}
	return related.Close()
}

var link = regexp.MustCompile(`https?://[^\s<>"]+[^\s<>".,;:!?)\]]`)

// textHTML is the text as simple HTML: paragraphs stay, web addresses become links and quoted
// lines get a bar. The picture of the signature comes in the place of the first line that stands for
// it, and a signature with formatting in the place of its text. Who changed that text sends the text.
func textHTML(text string, signature Signature, domain string) (string, []inlinePicture) {
	var pictures []inlinePicture
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	signed, picture := -1, signature.Picture
	own := strings.Split(signature.Full(), "\n")
	if signature.HTML != "" {
		signed = findLines(lines, own)
	}
	var b strings.Builder
	b.WriteString(`<div style="font-family:sans-serif;font-size:14px;line-height:1.5">`)
	quoted := false
	for i := 0; i < len(lines); i++ {
		line := lines[i]
		rest, isQuote := strings.CutPrefix(line, ">")
		if isQuote != quoted {
			if isQuote {
				b.WriteString(`<blockquote style="margin:8px 0;padding-left:12px;border-left:2px solid #ccc;color:#555">`)
			} else {
				b.WriteString(`</blockquote>`)
			}
			quoted = isQuote
		}
		if isQuote {
			line = strings.TrimPrefix(rest, " ")
		}
		if i == signed {
			var page string
			page, pictures = signature.page(domain)
			b.WriteString(page + "\n")
			i += len(own) - 1
			continue
		}
		if picture != nil && !isQuote && line == picture.Line() {
			cid := newID("logo") + "@" + domain
			pictures = append(pictures, inlinePicture{cid, picture.Name, picture.Type, picture.Data})
			fmt.Fprintf(&b, `<img src="cid:%s" alt="%s" width="%d" style="width:%dpx;max-width:100%%;height:auto;border:0">`+"<br>\n", cid, html.EscapeString(picture.Name), picture.Width, picture.Width)
			picture = nil
			continue
		}
		at := 0
		for _, m := range link.FindAllStringIndex(line, -1) {
			b.WriteString(html.EscapeString(line[at:m[0]]))
			u := html.EscapeString(line[m[0]:m[1]])
			b.WriteString(`<a href="` + u + `">` + u + `</a>`)
			at = m[1]
		}
		b.WriteString(html.EscapeString(line[at:]))
		b.WriteString("<br>\n")
	}
	if quoted {
		b.WriteString(`</blockquote>`)
	}
	b.WriteString(`</div>`)
	return b.String(), pictures
}

// findLines gives where some lines are in others, or -1. Spaces at the end of a line do not count.
func findLines(lines, part []string) int {
	same := func(a, b string) bool { return strings.TrimRight(a, " ") == strings.TrimRight(b, " ") }
	for i := 0; i+len(part) <= len(lines); i++ {
		if slices.EqualFunc(lines[i:i+len(part)], part, same) {
			return i
		}
	}
	return -1
}

var errTooLarge = errors.New("this is larger than 25 MB, which most mail servers refuse")
