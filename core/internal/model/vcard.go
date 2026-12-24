package model

import (
	"cmp"
	"strings"
	"unicode"
)

// maxCards limits how many cards one message yields: a shared address book
// can hold hundreds, and a chat bubble cannot show them.
const maxCards = 50

// ParseVCards reads the contact cards of a vCard file (version 2.1, 3.0 or
// 4.0; several cards may follow each other, as WhatsApp sends them). Anything
// it does not understand is skipped; a card without a name or a number or
// address gets no entry.
func ParseVCards(data []byte) []ContactCard {
	var cards []ContactCard
	var cur *ContactCard
	var fn, n string
	finish := func() {
		if cur == nil {
			return
		}
		cur.Name = firstNonEmptyString(fn, n, cur.Org)
		if cur.Name != "" || len(cur.Phones) > 0 || len(cur.Emails) > 0 {
			if cur.Name == "" && len(cur.Phones) > 0 {
				cur.Name = cur.Phones[0].Number
			}
			cards = append(cards, *cur)
		}
		cur = nil
	}
	for _, line := range unfold(string(data)) {
		name, params, value, ok := splitLine(line)
		if !ok {
			continue
		}
		switch name {
		case "BEGIN":
			if strings.EqualFold(value, "VCARD") {
				finish()
				cur, fn, n = &ContactCard{}, "", ""
			}
		case "END":
			if strings.EqualFold(value, "VCARD") {
				finish()
				if len(cards) >= maxCards {
					return cards
				}
			}
		default:
			if cur == nil {
				continue
			}
			switch name {
			case "FN":
				fn = unescapeText(value)
			case "N":
				n = nameFromN(value)
			case "ORG":
				cur.Org = strings.TrimSpace(strings.ReplaceAll(unescapeText(strings.Split(value, ";")[0]), "\n", " "))
			case "TEL":
				number := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(value), "tel:"))
				if number == "" {
					break
				}
				p := ContactPhone{Number: number, Label: phoneLabel(params), Digits: PhoneDigits(number)}
				// WhatsApp adds the number it knows the person by.
				if wa := params["waid"]; wa != "" && PhoneDigits(wa) != "" {
					p.Digits = PhoneDigits(wa)
				}
				cur.Phones = append(cur.Phones, p)
			case "EMAIL":
				if email := strings.TrimSpace(unescapeText(value)); email != "" {
					cur.Emails = append(cur.Emails, email)
				}
			}
		}
	}
	finish()
	return cards
}

// PhoneDigits returns a number as "+" and digits, or "" when it is too short
// to be a phone number. A number without a country code stays without one.
func PhoneDigits(s string) string {
	var b strings.Builder
	for i, r := range strings.TrimSpace(s) {
		switch {
		case r == '+' && i == 0:
			b.WriteRune(r)
		case unicode.IsDigit(r):
			b.WriteRune(r)
		}
	}
	out := b.String()
	if len(strings.TrimPrefix(out, "+")) < 5 {
		return ""
	}
	return out
}

// unfold joins continuation lines (starting with a space or tab).
func unfold(text string) []string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	var out []string
	for _, line := range strings.Split(text, "\n") {
		if (strings.HasPrefix(line, " ") || strings.HasPrefix(line, "\t")) && len(out) > 0 {
			out[len(out)-1] += line[1:]
			continue
		}
		if strings.TrimSpace(line) != "" {
			out = append(out, line)
		}
	}
	return out
}

// splitLine splits "item1.TEL;type=CELL;waid=3161:+31 6 1" into the upper-case
// property name (without a group prefix), its parameters (lower-case keys)
// and the value.
func splitLine(line string) (name string, params map[string]string, value string, ok bool) {
	head, value, found := cutOutsideQuotes(line, ':')
	if !found {
		return "", nil, "", false
	}
	parts := strings.Split(head, ";")
	name = strings.ToUpper(strings.TrimSpace(parts[0]))
	if i := strings.LastIndexByte(name, '.'); i >= 0 {
		name = name[i+1:] // "item1.TEL"
	}
	params = map[string]string{}
	for _, p := range parts[1:] {
		k, v, hasValue := strings.Cut(p, "=")
		k = strings.ToLower(strings.TrimSpace(k))
		if !hasValue { // vCard 2.1: "TEL;CELL:..."
			k, v = "type", k
		}
		v = strings.Trim(v, `"`)
		if old := params[k]; old != "" && k == "type" {
			v = old + "," + v
		}
		params[k] = v
	}
	return name, params, value, name != ""
}

func cutOutsideQuotes(s string, sep byte) (string, string, bool) {
	quoted := false
	for i := 0; i < len(s); i++ {
		switch {
		case s[i] == '"':
			quoted = !quoted
		case s[i] == sep && !quoted:
			return s[:i], s[i+1:], true
		}
	}
	return s, "", false
}

var phoneLabels = map[string]string{
	"cell": "Mobile", "mobile": "Mobile", "iphone": "Mobile", "home": "Home", "work": "Work",
	"main": "Main", "fax": "Fax", "pager": "Pager",
}

func phoneLabel(params map[string]string) string {
	for _, t := range strings.FieldsFunc(strings.ToLower(params["type"]), func(r rune) bool { return r == ',' || r == ' ' }) {
		if label, ok := phoneLabels[t]; ok {
			return label
		}
	}
	return ""
}

// nameFromN turns "Family;Given;Additional;Prefix;Suffix" into a display name.
func nameFromN(value string) string {
	f := strings.Split(value, ";")
	get := func(i int) string {
		if i < len(f) {
			return strings.TrimSpace(unescapeText(f[i]))
		}
		return ""
	}
	return strings.Join(strings.Fields(strings.Join([]string{get(3), get(1), get(2), get(0), get(4)}, " ")), " ")
}

func unescapeText(s string) string {
	if !strings.Contains(s, `\`) {
		return strings.TrimSpace(s)
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			switch s[i] {
			case 'n', 'N':
				b.WriteByte('\n')
			default:
				b.WriteByte(s[i])
			}
			continue
		}
		b.WriteByte(s[i])
	}
	return strings.TrimSpace(b.String())
}

func firstNonEmptyString(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

// IsVCard says whether an attachment is a contact file.
func IsVCard(mime, name string) bool {
	m := strings.ToLower(mime)
	if strings.HasPrefix(m, "text/vcard") || strings.HasPrefix(m, "text/x-vcard") || strings.HasPrefix(m, "text/directory") {
		return true
	}
	return strings.HasSuffix(strings.ToLower(name), ".vcf")
}

// FormatVCards writes contact cards as a vCard file, in the version every phone can read.
func FormatVCards(cards []ContactCard) []byte {
	var b strings.Builder
	line := func(parts ...string) { b.WriteString(strings.Join(parts, "") + "\r\n") }
	for _, c := range cards {
		name := escapeText(c.Name)
		line("BEGIN:VCARD")
		line("VERSION:3.0")
		line("N:;", name, ";;;")
		line("FN:", name)
		if c.Org != "" {
			line("ORG:", escapeText(c.Org))
		}
		for _, p := range c.Phones {
			kind := "CELL"
			switch p.Label {
			case "Home", "Work", "Main", "Fax", "Pager":
				kind = strings.ToUpper(p.Label)
			}
			// With this WhatsApp offers to write to the number. It only knows international ones.
			wa := ""
			if strings.HasPrefix(p.Digits, "+") || strings.HasPrefix(strings.TrimSpace(p.Number), "+") {
				wa = ";waid=" + strings.TrimPrefix(cmp.Or(p.Digits, PhoneDigits(p.Number)), "+")
			}
			line("TEL;type=", kind, wa, ":", oneLine(p.Number))
		}
		for _, e := range c.Emails {
			line("EMAIL:", escapeText(e))
		}
		line("END:VCARD")
	}
	return []byte(b.String())
}

// ContactsText writes contact cards as plain text: the name, and below it the numbers and addresses.
func ContactsText(cards []ContactCard) string {
	blocks := make([]string, 0, len(cards))
	for _, c := range cards {
		lines := []string{}
		add := func(s string) {
			if s = oneLine(s); s != "" && (len(lines) == 0 || lines[0] != s) {
				lines = append(lines, s)
			}
		}
		add(c.Name)
		add(c.Org)
		for _, p := range c.Phones {
			add(p.Number)
		}
		for _, e := range c.Emails {
			add(e)
		}
		blocks = append(blocks, strings.Join(lines, "\n"))
	}
	return strings.Join(blocks, "\n\n")
}

func oneLine(s string) string { return strings.Join(strings.Fields(s), " ") }

var vcardEscapes = strings.NewReplacer(`\`, `\\`, ",", `\,`, ";", `\;`)

func escapeText(s string) string { return vcardEscapes.Replace(oneLine(s)) }
