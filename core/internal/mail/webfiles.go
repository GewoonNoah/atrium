package mail

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"regexp"
	"slices"
	"strings"
)

// Pictures inside the mail of a web mailbox and the files with it. The app gets them from the page
// when somebody asks. Pictures stay with the text, in memory; files are only passed on.

const (
	maxWebFile     = 30 << 20 // the app has the same limit
	maxWebPictures = 12 << 20 // of one conversation
	// picturePart is how the part of a picture starts. Those of files start with 1.
	picturePart = "0."
)

// shownKinds are the pictures that a mail may show. SVG is not one of them: it can hold scripts.
var shownKinds = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/bmp": true}

var pictureName = regexp.MustCompile(`(?i)(?:src|originalsrc|background)\s*=\s*(?:"\s*cid:([^"]+)"|'\s*cid:([^']+)')`)

type webPicture struct {
	cid, kind string
	raw       []byte
}

// The page can also have broken pictures in older messages of the conversation.
func pictureIDs(source string) []string {
	var ids []string
	for _, found := range pictureName.FindAllStringSubmatch(source, -1) {
		cid := strings.TrimSpace(html.UnescapeString(cmp.Or(found[1], found[2])))
		if cid == "" || len(cid) > 1000 || slices.Contains(ids, cid) {
			continue
		}
		ids = append(ids, cid)
		if len(ids) == 100 {
			break
		}
	}
	return ids
}

// showPictures puts the pictures that are here in the messages that have them.
func (t *webTalk) showPictures() {
	if len(t.pictures) == 0 {
		return
	}
	for i := range t.parts {
		m := &t.parts[i].Message
		if !m.HiddenPictures {
			continue
		}
		m.inside = nil
		for n, p := range t.pictures {
			m.inside = append(m.inside, Attachment{Part: fmt.Sprint(picturePart, n+1), Name: "picture", Type: p.kind, Size: int64(len(p.raw)), Inline: true, CID: p.cid})
		}
		named, missing := 0, false
		for _, found := range pictureName.FindAllStringSubmatch(m.html, -1) {
			cid := strings.TrimSpace(html.UnescapeString(cmp.Or(found[1], found[2])))
			named++
			missing = missing || !slices.ContainsFunc(t.pictures, func(p webPicture) bool { return strings.EqualFold(p.cid, cid) })
		}
		m.HiddenPictures = missing || named == 0
	}
}

// addPictures keeps what the page gave with a conversation, when that is still here.
func (k *webTalks) addPictures(id, mark string, list []webPicture) {
	k.mu.Lock()
	defer k.mu.Unlock()
	t := k.kept[id]
	if t == nil {
		return
	}
	i := slices.IndexFunc(t.parts, func(m webMessage) bool { return m.mark == mark })
	if i < 0 {
		return
	}
	t.parts[i].asked = true
	left := maxWebPictures
	for _, p := range t.pictures {
		left -= len(p.raw)
	}
	for _, p := range list {
		if len(p.raw) > left || slices.ContainsFunc(t.pictures, func(o webPicture) bool { return strings.EqualFold(o.cid, p.cid) }) {
			continue
		}
		left -= len(p.raw)
		t.pictures = append(slices.Clip(t.pictures), p)
		t.size += len(p.raw)
		k.size += len(p.raw)
	}
	for len(k.order) > 1 && k.size > maxWebTexts {
		if k.order[0] == id {
			break // somebody is reading it
		}
		k.drop(k.order[0])
	}
}

// Pictures gets the pictures inside a message from the page of its web mailbox, once, and gives the
// message with them. What the page does not show stays hidden.
func (s *Service) Pictures(ctx context.Context, id string) (*Message, error) {
	boxID, key, web := SplitWebID(id)
	if !web {
		return s.Get(ctx, id)
	}
	t, i, err := s.webRead(ctx, id, nil)
	if err != nil {
		return nil, err
	}
	if !t.parts[i].HiddenPictures || t.parts[i].asked {
		return &t.parts[i].Message, nil
	}
	whole := WebID(boxID, key)
	mark := t.parts[i].mark
	got := s.talks.reading.DoChan("pictures "+whole+mark, func() (any, error) {
		raw, err := s.jobs.Run(context.WithoutCancel(ctx), Job{MailboxID: boxID, Action: JobPictures, Key: key,
			Near: s.nearOf(ctx, boxID, key), CIDs: pictureIDs(t.parts[i].html)})
		if err != nil {
			return nil, err
		}
		list, err := readPictures(raw)
		if err == nil {
			s.talks.addPictures(whole, mark, list)
		}
		return nil, err
	})
	select {
	case r := <-got:
		if r.Err != nil {
			return nil, r.Err
		}
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return s.Get(ctx, id)
}

func (s *Service) nearOf(ctx context.Context, mailboxID, key string) *Near {
	if n := s.WebNear(ctx, mailboxID, key); n != (Near{}) {
		return &n
	}
	return nil
}

func readPictures(raw json.RawMessage) ([]webPicture, error) {
	var in struct {
		Pictures []struct {
			CID  string `json:"cid"`
			Type string `json:"type"`
			Data []byte `json:"data"`
		} `json:"pictures"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, invalid("The page gave an answer that Atrium does not understand")
	}
	var out []webPicture
	left := maxWebPictures
	for _, p := range in.Pictures {
		if p.CID == "" || len(p.CID) > 1000 || !shownKinds[p.Type] || len(p.Data) == 0 || len(p.Data) > left {
			continue
		}
		left -= len(p.Data)
		out = append(out, webPicture{p.CID, p.Type, p.Data})
	}
	return out, nil
}

// webFile gives a picture that is here, or gets a file from the page.
func (s *Service) webFile(ctx context.Context, id, part string) (*Attachment, []byte, error) {
	boxID, key, _ := SplitWebID(id)
	t, i, err := s.webRead(ctx, id, nil)
	if err != nil {
		return nil, nil, err
	}
	m := &t.parts[i].Message
	if n := slices.IndexFunc(m.inside, func(a Attachment) bool { return a.Part == part }); n >= 0 {
		return &m.inside[n], t.pictures[n].raw, nil
	}
	n := slices.IndexFunc(m.Attachments, func(a Attachment) bool { return a.Part == part })
	if n < 0 {
		return nil, nil, ErrNotFound
	}
	a := m.Attachments[n]
	same := 0
	for _, p := range t.parts {
		for _, o := range p.Attachments {
			if o.Name == a.Name {
				same++
			}
		}
	}
	if same > 1 {
		return nil, nil, invalid("This conversation has several files with the name %q. Open the mail in its page to choose one", a.Name)
	}
	if a.Size > maxWebFile {
		return nil, nil, invalid("This file is larger than %d MB. Open the mail in its page", maxWebFile>>20)
	}
	raw, err := s.jobs.Run(ctx, Job{MailboxID: boxID, Action: JobFile, Key: key, Name: a.Name, Near: s.nearOf(ctx, boxID, key)})
	if err != nil {
		return nil, nil, err
	}
	var in struct {
		Data string `json:"data"`
	}
	if err = json.Unmarshal(raw, &in); err != nil {
		return nil, nil, invalid("The page gave an answer that Atrium does not understand")
	}
	data, err := base64.StdEncoding.DecodeString(in.Data)
	if err != nil {
		return nil, nil, invalid("The page did not give this file")
	}
	a.Size = int64(len(data))
	return &a, data, nil
}

// FileNamed finds a file by its name in a message, and in a web mailbox in its whole conversation. The
// name may be left out when there is only one.
func (s *Service) FileNamed(ctx context.Context, id, name string) (messageID, part string, err error) {
	var mails []Message
	if _, _, web := SplitWebID(id); web {
		read, err := s.ReadWeb(ctx, id, nil)
		if err != nil {
			return "", "", err
		}
		mails = read.Mails
	} else {
		m, err := s.Get(ctx, id)
		if err != nil {
			return "", "", err
		}
		mails = []Message{*m}
	}
	want := oneLine(name)
	var names []string
	for _, m := range mails {
		for _, a := range m.Attachments {
			if a.Inline && want == "" || want != "" && !strings.EqualFold(oneLine(a.Name), want) {
				continue
			}
			messageID, part = m.ID, a.Part
			names = append(names, a.Name)
		}
	}
	switch {
	case len(names) == 1:
		return messageID, part, nil
	case len(names) == 0 && want == "":
		return "", "", invalid("This mail has no files")
	case len(names) == 0:
		return "", "", invalid("This mail has no file with that name. Look in read_mail for the names")
	case want == "":
		return "", "", invalid("This mail has several files, so give the name of one: %s", strings.Join(names[:min(len(names), 20)], "; "))
	}
	return "", "", invalid("This mail has several files with that name. Tell the user to open it in Atrium")
}

// WebFolders gives the folders of a web mailbox that are known here, and else asks its page. With
// anew it always asks. Their path is their id.
func (s *Service) WebFolders(ctx context.Context, mailboxID string, anew bool) ([]Folder, error) {
	if err := s.webMailbox(ctx, mailboxID); err != nil {
		return nil, err
	}
	if !anew {
		rows, err := s.db.r.QueryContext(ctx, `SELECT path, name, max(total, 0), (SELECT COUNT(*) FROM web_lines l WHERE l.mailbox_id = f.mailbox_id AND l.path = f.path AND l.unread = 1), role FROM web_folders f WHERE mailbox_id = ? ORDER BY path COLLATE NOCASE`, mailboxID)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		var out []Folder
		for rows.Next() {
			f := Folder{MailboxID: mailboxID}
			if err = rows.Scan(&f.ID, &f.Name, &f.Total, &f.Unread, &f.Role); err != nil {
				return nil, err
			}
			out = append(out, f)
		}
		if err = rows.Err(); err != nil || len(out) > 0 {
			return out, err
		}
	}
	raw, err := s.jobs.Run(ctx, Job{MailboxID: mailboxID, Action: JobFolders})
	if err != nil {
		return nil, err
	}
	var in struct {
		Folders []WebFolder `json:"folders"`
	}
	if err = json.Unmarshal(raw, &in); err != nil {
		return nil, err
	}
	out := make([]Folder, 0, len(in.Folders))
	for _, f := range in.Folders {
		folder := Folder{ID: f.Key, MailboxID: mailboxID, Name: f.Name, Unread: f.Unread, Role: f.Role}
		if f.Total != nil {
			folder.Total = *f.Total
		}
		out = append(out, folder)
	}
	if len(out) > 0 {
		err = s.PutWebFolders(ctx, mailboxID, in.Folders)
	}
	return out, err
}

// WebFolder finds a folder of a web mailbox by its path, and else by its name or the end of its path.
func (s *Service) WebFolder(ctx context.Context, mailboxID, asked string) (string, error) {
	bare := func(text string) string {
		parts := strings.Split(strings.ToLower(oneLine(text)), ">")
		for i := range parts {
			parts[i] = strings.TrimSpace(parts[i])
		}
		return strings.Join(parts, " > ")
	}
	want := bare(asked)
	for _, anew := range []bool{false, true} {
		list, err := s.WebFolders(ctx, mailboxID, anew)
		if err != nil {
			return "", err
		}
		for _, fits := range []func(Folder) bool{
			func(f Folder) bool { return bare(f.ID) == want },
			func(f Folder) bool { return bare(f.Name) == want },
			func(f Folder) bool { return strings.HasSuffix(bare(f.ID), " > "+want) },
		} {
			var found, away []string
			for _, f := range list {
				if !fits(f) {
					continue
				}
				if slices.ContainsFunc(list, func(t Folder) bool { return t.Role != "" && strings.HasPrefix(f.ID, t.ID+" > ") }) {
					away = append(away, f.ID) // thrown away: only when nothing else has that name
				} else {
					found = append(found, f.ID)
				}
			}
			if len(found) == 0 {
				found = away
			}
			if len(found) == 1 {
				return found[0], nil
			}
			if len(found) > 1 {
				return "", invalid("There are several folders with that name: %s", strings.Join(found[:min(len(found), 5)], "; "))
			}
		}
	}
	return "", invalid("There is no folder %q in this mailbox", clip(oneLine(asked), 200))
}
