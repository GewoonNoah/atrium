package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/model"
)

// What an agent may do with mail. Every route says which level it needs; the level is what the
// person chose in the settings, not something the agent can send along.

const (
	sendWindow = time.Hour
	sendMax    = 30 // mails an agent can send in that time without a question
)

// sendLimit stops an agent that keeps on sending.
type sendLimit struct {
	mu   sync.Mutex
	sent []time.Time
}

func (l *sendLimit) take(now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	kept := l.sent[:0]
	for _, t := range l.sent {
		if now.Sub(t) < sendWindow {
			kept = append(kept, t)
		}
	}
	l.sent = kept
	if len(l.sent) >= sendMax {
		return false
	}
	l.sent = append(l.sent, now)
	return true
}

func notAllowedMail() error {
	return &apiError{http.StatusForbidden, "not_allowed", "The user does not allow this. They can change it in Atrium: Settings, AI and speech, AI agents, Mail"}
}

func (s *Server) agentMailRoutes(mux *http.ServeMux, route func(string, handlerFunc)) {
	if s.Mail == nil || s.Agent == nil {
		return
	}
	// Every route here reaches only the mailboxes that the person shares with agents.
	within := func(fn handlerFunc) handlerFunc {
		return func(w http.ResponseWriter, r *http.Request) (any, error) {
			return fn(w, r.WithContext(mail.Within(r.Context(), s.Agent.MailOnly())))
		}
	}
	open := route
	route = func(pattern string, fn handlerFunc) { open(pattern, within(fn)) }
	needs := func(levels string, fn handlerFunc) handlerFunc {
		return func(w http.ResponseWriter, r *http.Request) (any, error) {
			if level := s.Agent.MailLevel(); !strings.Contains(levels, level) {
				return nil, notAllowedMail()
			}
			return fn(w, r)
		}
	}
	const reading, changing = "read ask full", "ask full"
	// Managing mailboxes goes with access itself, like managing accounts.
	open("GET /v1/agent/mail/mailboxes", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		all, err := s.Mail.Mailboxes(r.Context())
		if err != nil {
			return nil, err
		}
		list, err := s.Mail.Mailboxes(mail.Within(r.Context(), s.Agent.MailOnly()))
		out := map[string]any{"mailboxes": list, "allowed": s.Agent.MailLevel()}
		if n := len(all) - len(list); n > 0 {
			out["not_shared"] = n
		}
		return out, err
	})
	route("PATCH /v1/agent/mail/mailboxes/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in mail.Patch
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		in.Password = nil // only the person types passwords, in the app
		if in.Sender != nil && !strings.Contains(changing, s.Agent.MailLevel()) {
			// Everybody who gets mail sees that name.
			return nil, notAllowedMail()
		}
		return s.Mail.Update(r.Context(), r.PathValue("id"), in)
	})
	route("POST /v1/agent/mail/mailboxes/{id}/reconnect", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Reconnect(r.Context(), r.PathValue("id"))
	})
	route("POST /v1/agent/mail/requests", s.agentMailAsk)

	route("GET /v1/agent/mail/mailboxes/{id}/folders", needs(reading, func(_ http.ResponseWriter, r *http.Request) (any, error) {
		id := r.PathValue("id")
		if box, err := s.Mail.Mailbox(r.Context(), id); err == nil && box.Kind == mail.KindWeb {
			return s.Mail.WebFolders(r.Context(), id, true)
		}
		return s.Mail.Folders(r.Context(), id)
	}))
	route("POST /v1/agent/mail/mailboxes/{id}/folders", needs(changing, func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Name   string `json:"name"`
			Parent string `json:"parent_id"` // or its name
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		if in.Parent != "" {
			var err error
			if in.Parent, err = s.folderNamed(r.Context(), r.PathValue("id"), in.Parent); err != nil {
				return nil, err
			}
		}
		return s.Mail.NewFolder(r.Context(), r.PathValue("id"), in.Parent, in.Name)
	}))
	route("PATCH /v1/agent/mail/mailboxes/{id}/folders/{folder}", needs(changing, func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Name string `json:"name"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		id, err := s.folderNamed(r.Context(), r.PathValue("id"), r.PathValue("folder"))
		if err != nil {
			return nil, err
		}
		return s.Mail.RenameFolder(r.Context(), r.PathValue("id"), id, in.Name)
	}))
	route("DELETE /v1/agent/mail/mailboxes/{id}/folders/{folder}", needs(changing, s.agentRemoveFolder))
	route("POST /v1/agent/mail/tidy", needs(changing, s.agentTidyMail))
	route("GET /v1/agent/mail/messages", needs(reading, s.agentListMail))
	route("GET /v1/agent/mail/messages/{id}", needs(reading, s.agentReadMail))
	file := needs(reading, func(w http.ResponseWriter, r *http.Request) (any, error) {
		id, part, err := s.Mail.FileNamed(r.Context(), r.PathValue("id"), r.URL.Query().Get("name"))
		if err != nil {
			return nil, err
		}
		a, raw, err := s.Mail.File(r.Context(), id, part)
		if err == nil {
			writeMailFile(w, a, raw)
		}
		return nil, err
	})
	mux.HandleFunc("GET /v1/agent/mail/messages/{id}/file", func(w http.ResponseWriter, r *http.Request) {
		if _, err := within(file)(w, r); err != nil {
			s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
		}
	})
	route("POST /v1/agent/mail/change", needs(changing, s.agentChangeMail))
	route("POST /v1/agent/mail/drafts", needs(changing, s.agentDraft))
	route("POST /v1/agent/mail/send", needs(changing, s.agentSend))
	s.agentMailExtra(route, needs)
}

// webTogether is how long the pages of web mailboxes may take together. The agent waits 75 seconds.
const webTogether = 65 * time.Second

// inWeb is the job that gives this part of a web mailbox. A page has one search for all folders, so
// the inbox only counts without words.
func inWeb(q mail.Query) mail.Job {
	j := mail.Job{Action: mail.JobList, Text: strings.TrimSpace(q.Text), Limit: q.Limit}
	if j.Text != "" {
		j.Action = mail.JobSearch
	}
	if q.Role != mail.RoleInbox {
		j.Folder = q.Role
	}
	return j
}

func (s *Server) agentListMail(_ http.ResponseWriter, r *http.Request) (any, error) {
	ctx, q := r.Context(), mailQuery(r)
	if q.Limit <= 0 {
		q.Limit = 25
	}
	q.Limit = min(q.Limit, 100)
	if q.Role != "" && !slices.Contains([]string{mail.RoleInbox, mail.RoleSent, mail.RoleDrafts, mail.RoleArchive, mail.RoleJunk, mail.RoleTrash}, q.Role) {
		return nil, badRequest("The folder is inbox, sent, drafts, archive, junk or trash")
	}
	list, err := s.Mail.Mailboxes(ctx)
	if err != nil {
		return nil, err
	}
	var web []mail.Mailbox
	for _, m := range list {
		if m.Kind != mail.KindWeb {
			continue
		}
		if m.ID != q.MailboxID {
			web = append(web, m)
			continue
		}
		if q.Text != "" && q.Role == "" && q.FolderID == "" && r.URL.Query().Get("server") != "1" {
			out, err := s.fromArchive(ctx, m, q)
			if out != nil || err != nil {
				return out, err
			}
		}
		switch {
		case q.Before > 0:
			return nil, badRequest("The page of a web mailbox gives its newest mail and has no next page. Ask for more at once with limit, at most 100, or search")
		case q.Starred && m.Provider == mail.ProviderGmailWeb:
			return nil, badRequest("Atrium does not see stars in Gmail on the web")
		}
		j := inWeb(q)
		j.MailboxID = m.ID
		if q.FolderID != "" {
			j.Folder, j.Path = "", q.FolderID
		}
		raw, _, err := s.webRows(ctx, j)
		if err != nil {
			return nil, err
		}
		out := map[string]any{}
		if err = json.Unmarshal(raw, &out); err != nil {
			return nil, err
		}
		return withWebIDs(out, m.ID, q), nil
	}
	if q.MailboxID != "" {
		if _, err = s.Mail.Mailbox(ctx, q.MailboxID); err != nil {
			return nil, err
		}
		if q.FolderID != "" {
			if q.FolderID, err = s.folderNamed(ctx, q.MailboxID, q.FolderID); err != nil {
				return nil, err
			}
		}
	}
	if q.MailboxID != "" || q.FolderID != "" || q.Starred || q.Before > 0 {
		web = nil // not of a web mailbox, or something that its page cannot give
	}
	if q.Text == "" && (q.Role != "" || q.FolderID != "") {
		// Other folders than the inbox are not kept up to date all the time.
		if err = s.Mail.Refresh(ctx, q); err != nil && !errors.Is(err, mail.ErrOffline) {
			return nil, err
		}
	}
	// The pages are asked below, and know better than the archive what is in a folder now.
	q.NoWeb = q.Text == "" && q.Role != "" && q.Role != mail.RoleInbox && len(web) > 0
	page, err := s.Mail.List(ctx, q)
	if err != nil {
		return nil, err
	}
	// Here is only the start of the inbox of a web mailbox, and IMAP mail of the last while.
	inbox := q.Text == "" && (q.Role == "" || q.Role == mail.RoleInbox)
	further := q.Text != "" && (r.URL.Query().Get("server") == "1" || len(page.Messages) == 0 && q.Before == 0)
	var problems []mail.Unsearched
	var found []mail.Message
	if further || !inbox && q.Text == "" && len(web) > 0 {
		var wg sync.WaitGroup
		var missed []mail.Unsearched
		var ownErr error
		limited, cancel := context.WithTimeout(ctx, webTogether)
		defer cancel()
		if further {
			wg.Go(func() { missed, ownErr = s.Mail.SearchServers(limited, q) })
		}
		found, problems = s.askWeb(limited, web, inWeb(q))
		wg.Wait()
		if ownErr != nil {
			return nil, ownErr
		}
		problems = append(problems, missed...)
		if further {
			if page, err = s.Mail.List(ctx, q); err != nil {
				return nil, err
			}
		}
		addFound(page, found, q)
	}
	out := map[string]any{"messages": page.Messages, "more": page.More}
	if len(problems) > 0 {
		out["not_searched"] = problems // without this, an empty answer would look like there is nothing
	}
	if q.Text != "" && !further {
		partly, err := s.partlySearched(ctx, q, web)
		if err != nil {
			return nil, err
		}
		if len(partly) > 0 {
			out["partly_searched"] = partly
		}
	}
	if !inbox || len(web) == 0 {
		return out, nil
	}
	seen, err := s.Mail.WebSeen(ctx)
	if err != nil {
		return nil, err
	}
	var included, skipped []map[string]any
	for _, m := range web {
		entry := map[string]any{"mailbox_id": m.ID, "name": m.Name}
		if at, ok := seen[m.ID]; ok {
			entry["checked_at"] = at
			included = append(included, entry)
		} else {
			skipped = append(skipped, entry)
		}
	}
	if len(included) > 0 {
		out["web_mailboxes"] = included // as they were at that time
	}
	if len(skipped) > 0 {
		out["not_included"] = skipped // nobody opened these yet, so only their page knows
	}
	return out, nil
}

// fromArchive searches one web mailbox on this computer. nil when its page has to do it: not
// everything was read yet, or nothing is found.
func (s *Server) fromArchive(ctx context.Context, m mail.Mailbox, q mail.Query) (any, error) {
	if ready, err := s.Mail.WebArchived(ctx, m.ID); err != nil || !ready {
		return nil, err
	}
	page, err := s.Mail.List(ctx, q)
	if err != nil || len(page.Messages) == 0 {
		return nil, err
	}
	return map[string]any{"messages": page.Messages, "more": page.More, "partly_searched": []string{m.Name}}, nil
}

// partlySearched are the mailboxes that have more mail than a search on this computer goes through.
func (s *Server) partlySearched(ctx context.Context, q mail.Query, web []mail.Mailbox) ([]string, error) {
	var out []string
	index, err := s.Mail.Index(ctx)
	if err != nil {
		return nil, err
	}
	for _, i := range index {
		if !i.Web && !i.Done && (q.MailboxID == "" || q.MailboxID == i.MailboxID) {
			out = append(out, i.Name)
		}
	}
	for _, b := range web {
		out = append(out, b.Name)
	}
	return out, nil
}

// addFound puts what the pages gave between the messages that were here.
func addFound(page *mail.Page, found []mail.Message, q mail.Query) {
	have := map[string]bool{}
	for _, m := range page.Messages {
		have[m.ID] = true
	}
	for _, m := range found {
		if !have[m.ID] && (m.Unread || !q.Unread) {
			page.Messages = append(page.Messages, m)
		}
	}
	slices.SortStableFunc(page.Messages, func(a, b mail.Message) int { return cmp.Compare(b.Date, a.Date) })
	if len(page.Messages) > q.Limit {
		page.Messages, page.More = page.Messages[:q.Limit], true
	}
}

// withWebIDs turns the keys of the page into ids that say which mailbox they are from.
func withWebIDs(out map[string]any, mailboxID string, q mail.Query) map[string]any {
	list, _ := out["messages"].([]any)
	kept := []any{}
	for _, raw := range list {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if unread, _ := m["unread"].(bool); q.Unread && !unread {
			continue
		}
		if starred, _ := m["starred"].(bool); q.Starred && !starred {
			continue
		}
		key, _ := m["key"].(string)
		delete(m, "key")
		m["id"], m["mailbox_id"] = mail.WebID(mailboxID, key), mailboxID
		kept = append(kept, m)
	}
	out["messages"] = kept
	return out
}

func (s *Server) agentReadMail(_ http.ResponseWriter, r *http.Request) (any, error) {
	id := r.PathValue("id")
	if _, _, ok := mail.SplitWebID(id); ok {
		return s.agentReadWeb(r.Context(), id)
	}
	m, err := s.Mail.Get(r.Context(), id)
	if err != nil {
		return nil, err
	}
	m.Text = cutText(m.Text, maxAgentText)
	return m, nil
}

func (s *Server) agentChangeMail(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs      []string `json:"ids"`
		Change   string   `json:"change"`
		FolderID string   `json:"folder_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	web, own := splitWeb(in.IDs)
	if len(web) > 0 {
		limited, cancel := context.WithTimeout(r.Context(), webTogether)
		defer cancel()
		change := mail.Job{Action: map[string]string{"archive": mail.JobArchive, "trash": mail.JobTrash, "read": mail.JobSeen, "unread": mail.JobUnread, "star": mail.JobStar, "unstar": mail.JobUnstar}[in.Change]}
		switch {
		case in.Change == "inbox", in.Change == "junk":
			var err error
			if change, err = s.webRole(limited, web, in.Change); err != nil {
				return nil, err
			}
		case in.Change == "star", in.Change == "unstar":
			if err := s.onlyOutlook(limited, web); err != nil {
				return nil, err
			}
		case in.Change == "move" && in.FolderID == "":
			return nil, badRequest("Give the folder_id to move to")
		case in.Change == "move":
			var err error
			if change, err = s.webMove(limited, web, in.FolderID); err != nil {
				return nil, err
			}
		case change.Action == "":
			return nil, badRequest("In a web mailbox you can only archive, trash, move to a folder, junk or the inbox, star, or mark as read or unread")
		}
		if err := s.changeWeb(limited, web, change); err != nil {
			return nil, err
		}
	}
	if len(own) > 0 || len(web) == 0 {
		if err := s.changeOwn(r.Context(), own, in.Change, in.FolderID); err != nil {
			return nil, err
		}
	}
	return map[string]any{"ok": true}, nil
}

// changeOwn changes mail of mailboxes that are not a web page.
func (s *Server) changeOwn(ctx context.Context, ids []string, change, folderID string) error {
	yes, no := true, false
	switch change {
	case "read":
		return s.Mail.Mark(ctx, ids, &no, nil)
	case "unread":
		return s.Mail.Mark(ctx, ids, &yes, nil)
	case "star":
		return s.Mail.Mark(ctx, ids, nil, &yes)
	case "unstar":
		return s.Mail.Mark(ctx, ids, nil, &no)
	case "archive", "trash", "junk", "inbox":
		return s.Mail.Move(ctx, ids, change, "")
	case "move":
		if folderID == "" {
			return badRequest("Give the folder_id to move to")
		}
		return s.Mail.Move(ctx, ids, "", folderID)
	}
	return badRequest("The change is read, unread, star, unstar, archive, trash, junk, inbox or move")
}

func (s *Server) agentDraft(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		mail.Outgoing
		ReplyAll bool   `json:"reply_all"`
		DraftID  string `json:"draft_id"`
		Quote    *bool  `json:"quote"`
	}
	if err := decodeLarge(w, r, &in); err != nil {
		return nil, err
	}
	ctx, out := r.Context(), in.Outgoing
	if in.DraftID != "" {
		return s.changeDraft(ctx, out, in.DraftID)
	}
	if box, key, ok := mail.SplitWebID(out.ReplyTo); ok {
		return s.draftWebAnswer(ctx, out, box, key, in.ReplyAll)
	}
	if box, _, ok := mail.SplitWebID(out.Forward); ok {
		return s.draftWebForward(ctx, out, box)
	}
	if out.ReplyTo != "" && len(out.To)+len(out.Cc)+len(out.Bcc) == 0 {
		if err := s.addressAnswer(ctx, &out, in.ReplyAll); err != nil {
			return nil, err
		}
	}
	out, box, err := s.checkAgentMail(ctx, out, true)
	if err != nil {
		return nil, err
	}
	// A draft has to be ready to send, so it gets what a person sees when they write one here.
	if out, err = s.finished(ctx, out, box, in.Quote == nil || *in.Quote); err != nil {
		return nil, err
	}
	if box.Kind == mail.KindWeb {
		// The page adds the signature that the person has there, and the app that of Atrium otherwise.
		done, err := s.signedJob(ctx, mail.Job{MailboxID: box.ID, Action: mail.JobDraft, Mail: &out})
		if err != nil {
			return nil, err
		}
		return withSignature(draftSaved(out, ""), done["signature"]), nil
	}
	id, err := s.Mail.SaveDraft(ctx, out)
	if err != nil {
		return nil, err
	}
	by, err := s.signedBy(ctx, out.MailboxID)
	if err != nil {
		return nil, err
	}
	return withSignature(draftSaved(out, id), by), nil
}

// signedBy tells who signs mail that Atrium writes itself, in the words of the web pages.
func (s *Server) signedBy(ctx context.Context, mailboxID string) (string, error) {
	signature, err := s.Mail.Signature(ctx, mailboxID)
	if err != nil || signature.Full() == "" {
		return "none", err
	}
	return "atrium", nil
}

// withSignature tells whether there is a signature under a mail, because nobody sees that from here.
func withSignature(done map[string]any, by any) map[string]any {
	switch by {
	case "page", "atrium":
		done["signature"] = "added"
	case "text":
		done["signature"] = "added"
		done["note"] = "The page did not take the picture of the signature. Tell the user to add it before they send this mail"
		if done["status"] == "sent" {
			done["note"] = "The page did not take the picture of the signature, so the mail went out without it. Tell the user"
		}
	case "none":
		done["signature"] = "none"
		done["note"] = "This mailbox has no signature. Tell the user: they can make one, also with a logo, in Atrium under Mail, Signatures and templates"
		if done["status"] == "sent" {
			done["note"] = "The mail went out without a signature, because this mailbox has none. Tell the user: they can make one, also with a logo, in Atrium under Mail, Signatures and templates"
		}
	default:
		done["signature"] = "unknown"
	}
	return done
}

// agentRemoveFolder removes an empty folder at once. With mail in it the person decides, at every
// level: the mail can come back from the trash, but not to where it was.
func (s *Server) agentRemoveFolder(_ http.ResponseWriter, r *http.Request) (any, error) {
	box := r.PathValue("id")
	id, err := s.folderNamed(r.Context(), box, r.PathValue("folder"))
	if err != nil {
		return nil, err
	}
	folder, err := s.Mail.CheckRemoval(r.Context(), box, id)
	if err != nil {
		return nil, err
	}
	if folder.Total > 0 {
		return s.askPerson(agent.Request{Action: agent.ActionMailFolderRemove, MailboxID: box, Folder: &folder})
	}
	if err = s.Mail.RemoveFolder(r.Context(), box, folder); err != nil {
		return nil, err
	}
	return map[string]any{"status": "removed", "name": folder.Name}, nil
}

// folderNamed finds a folder of a mailbox by its id, and else by its name.
func (s *Server) folderNamed(ctx context.Context, mailboxID, asked string) (string, error) {
	list, err := s.Mail.Folders(ctx, mailboxID)
	if err != nil {
		return "", err
	}
	var named []string
	for _, f := range list {
		if f.ID == asked {
			return asked, nil
		}
		if strings.EqualFold(f.Name, strings.TrimSpace(asked)) {
			named = append(named, f.ID)
		}
	}
	switch len(named) {
	case 0:
		return "", badRequest("There is no such folder in this mailbox. Look in list_mail_folders")
	case 1:
		return named[0], nil
	}
	return "", badRequest("There are several folders with that name. Give the id from list_mail_folders")
}

func draftSaved(out mail.Outgoing, id string) map[string]any {
	to := []string{}
	for _, a := range slices.Concat(out.To, out.Cc) {
		to = append(to, a.Email)
	}
	done := map[string]any{"status": "draft saved", "to": to, "subject": out.Subject}
	if id != "" {
		done["id"] = id
	}
	return done
}

// changeDraft puts another version in the place of a draft. What is left out stays as it was.
func (s *Server) changeDraft(ctx context.Context, out mail.Outgoing, id string) (any, error) {
	if _, _, ok := mail.SplitWebID(id); ok {
		return nil, badRequest("A draft in a web mailbox can only be changed in its own page. Save a new one, and tell the user that the old one is still there")
	}
	if out.ReplyTo != "" {
		return nil, badRequest("Leave out reply_to_id: the draft keeps the mail that it answers")
	}
	if out.Forward != "" {
		return nil, badRequest("Leave out forward_id: make a new draft to forward a mail")
	}
	out.HTML = ""
	if strings.TrimSpace(out.Text) != "" {
		// The new text comes in the place of all of the old one, also of the signature that was there.
		old, err := s.Mail.Get(ctx, id)
		if err != nil {
			return nil, err
		}
		signature, err := s.Mail.Signature(ctx, old.MailboxID)
		if err != nil {
			return nil, err
		}
		out.Text = signature.Under(out.Text)
	}
	saved, newID, err := s.Mail.ReplaceDraft(ctx, id, out)
	if err != nil {
		return nil, err
	}
	return draftSaved(saved, newID), nil
}

// draftWebForward forwards a mail in the page of its mailbox, which adds the old mail and its files.
func (s *Server) draftWebForward(ctx context.Context, out mail.Outgoing, boxID string) (any, error) {
	if out.ReplyTo != "" {
		return nil, badRequest("Answer a mail or forward it, not both")
	}
	if out.MailboxID != "" && out.MailboxID != boxID {
		return nil, badRequest("That message is in another mailbox. A web mailbox can only forward its own mail")
	}
	out.HTML = ""
	web, err := s.writeWeb(ctx, out, false, mail.JobDraft)
	if err != nil {
		return nil, err
	}
	if !web {
		return nil, mail.ErrNotFound // no such mailbox, or one that is not shared: nothing was saved
	}
	return withSignature(draftSaved(out, ""), nil), nil
}

// draftWebAnswer answers a mail in the page of its mailbox, which fills in the people and the subject.
func (s *Server) draftWebAnswer(ctx context.Context, out mail.Outgoing, boxID, key string, all bool) (any, error) {
	if out.MailboxID != "" && out.MailboxID != boxID {
		return nil, badRequest("That message is in another mailbox. An answer goes out from the mailbox that the message is in")
	}
	if len(out.To)+len(out.Cc)+len(out.Bcc) > 0 || out.Subject != "" {
		return nil, badRequest("For an answer in a web mailbox, leave out to, cc, bcc and subject: the page fills them in. Use reply_all to answer everybody")
	}
	if strings.TrimSpace(out.Text) == "" {
		return nil, badRequest("Give the text of the answer")
	}
	out.MailboxID, out.ReplyTo = boxID, ""
	out, _, err := s.checkAgentMail(ctx, out, true)
	if err != nil {
		return nil, err
	}
	done, err := s.signedJob(ctx, mail.Job{MailboxID: boxID, Action: mail.JobDraft, Key: key, Near: s.near(ctx, boxID, key), ReplyAll: all, Mail: &out})
	if err != nil {
		return nil, err
	}
	return withSignature(map[string]any{"status": "draft saved", "to": done["to"]}, done["signature"]), nil
}

// addressAnswer fills in who gets an answer and what it is about, like a mail program does.
func (s *Server) addressAnswer(ctx context.Context, out *mail.Outgoing, all bool) error {
	m, err := s.Mail.Get(ctx, out.ReplyTo)
	if err != nil {
		return err
	}
	box, err := s.Mail.Mailbox(ctx, m.MailboxID)
	if err != nil {
		return err
	}
	taken := map[string]bool{}
	add := func(to *[]mail.Address, list []mail.Address) {
		for _, a := range list {
			if key := strings.ToLower(a.Email); key != "" && !taken[key] {
				taken[key] = true
				*to = append(*to, a)
			}
		}
	}
	switch {
	case strings.EqualFold(m.From.Email, box.Email):
		add(&out.To, m.To) // an own mail: more to the same people
	case len(m.ReplyTo) > 0:
		add(&out.To, m.ReplyTo)
	default:
		add(&out.To, []mail.Address{m.From})
	}
	if all {
		taken[strings.ToLower(box.Email)] = true
		add(&out.Cc, slices.Concat(m.To, m.Cc))
	}
	if out.Subject == "" {
		out.Subject = model.ReplySubject(m.Subject)
	}
	return nil
}

// agentMail reads and checks a mail of an agent.
func (s *Server) agentMail(w http.ResponseWriter, r *http.Request) (mail.Outgoing, mail.Mailbox, error) {
	var out mail.Outgoing
	if err := decodeLarge(w, r, &out); err != nil {
		return out, mail.Mailbox{}, err
	}
	return s.checkAgentMail(r.Context(), out, false)
}

func (s *Server) checkAgentMail(ctx context.Context, out mail.Outgoing, draft bool) (mail.Outgoing, mail.Mailbox, error) {
	// The person is asked about the text, so nothing else may go out.
	out.HTML = ""
	if _, _, ok := mail.SplitWebID(out.Forward); ok {
		return out, mail.Mailbox{}, badRequest("Mail of a web mailbox can only be forwarded as a draft. Use draft_mail with forward_id, and ask the user to send it")
	}
	if _, _, ok := mail.SplitWebID(out.ReplyTo); ok {
		return out, mail.Mailbox{}, badRequest("In a web mailbox an answer can only be a draft. Use draft_mail with reply_to_id, and ask the user to send it")
	}
	var err error
	if out.Forward != "" {
		if out.ReplyTo != "" {
			return out, mail.Mailbox{}, badRequest("Answer a mail or forward it, not both")
		}
		if out, err = s.Mail.TakeForward(ctx, out); err != nil {
			return out, mail.Mailbox{}, err
		}
	}
	if out, err = s.Mail.Validate(ctx, out, draft); err != nil {
		return out, mail.Mailbox{}, err
	}
	box, err := s.Mail.Mailbox(ctx, out.MailboxID)
	return out, box, err
}

func (s *Server) agentSend(w http.ResponseWriter, r *http.Request) (any, error) {
	out, box, err := s.agentMail(w, r)
	if err != nil {
		return nil, err
	}
	if out, err = s.finished(r.Context(), out, box, false); err != nil {
		return nil, err
	}
	if s.sendsAlone(out) {
		if !s.mailSent.take(time.Now()) {
			return nil, tooMuchMail()
		}
		by, err := s.sendMail(r.Context(), out, box)
		if err != nil {
			return nil, err
		}
		return withSignature(map[string]any{"status": "sent"}, by), nil
	}
	ask, err := s.askToSend(r.Context(), out, box)
	if err != nil {
		return nil, err
	}
	return s.askPerson(ask)
}

// sendsAlone says whether a mail goes out without a question. One with files never does: an agent
// could be talked into sending any file on the computer.
func (s *Server) sendsAlone(out mail.Outgoing) bool {
	return s.Agent.MailLevel() == agent.MailFull && len(out.Files) == 0
}

// askToSend is the question about a mail. The page of a web mailbox adds a signature later, so the
// person sees that one beside the text.
func (s *Server) askToSend(ctx context.Context, out mail.Outgoing, box mail.Mailbox) (agent.Request, error) {
	shown := out
	shown.Files = nil
	ask := agent.Request{Action: agent.ActionMailSend, MailboxID: box.ID, Mail: &shown, Send: &out}
	for _, f := range out.Files {
		ask.MailFiles = append(ask.MailFiles, mail.PlannedFile{Name: f.Name, Type: f.Type, Size: int64(len(f.Data))})
	}
	if box.Kind != mail.KindWeb {
		return ask, nil
	}
	signature, err := s.Mail.Signature(ctx, box.ID)
	ask.Signed = signature.Full()
	return ask, err
}

// finished gives a mail of an agent the text that goes out, before the person is asked about it: with
// the signature, and the mail that it answers (with quote) or forwards. The page of a web mailbox adds
// the signature by itself.
func (s *Server) finished(ctx context.Context, out mail.Outgoing, box mail.Mailbox, quote bool) (mail.Outgoing, error) {
	var err error
	switch {
	case box.Kind != mail.KindWeb:
		out.Text, err = s.Mail.Finish(ctx, out, quote)
	case out.Forward != "":
		out.Text, err = s.Mail.Forwarded(ctx, out.Forward, out.Text)
	}
	out.Forward = "" // its text and files are in the mail now
	return out, err
}

// sendMail sends a mail and tells who put the signature under it, see withSignature.
func (s *Server) sendMail(ctx context.Context, out mail.Outgoing, box mail.Mailbox) (any, error) {
	if box.Kind == mail.KindWeb {
		done, err := s.signedJob(ctx, mail.Job{MailboxID: box.ID, Action: mail.JobSend, Mail: &out})
		return done["signature"], err
	}
	by, err := s.signedBy(ctx, box.ID)
	if err != nil {
		return nil, err
	}
	return by, s.Mail.Send(ctx, out)
}

func (s *Server) agentMailAsk(w http.ResponseWriter, r *http.Request) (any, error) {
	var in agent.Request
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	ask := agent.Request{Action: in.Action}
	switch in.Action {
	case agent.ActionMailAdd:
		if len(in.Mailboxes) == 0 || len(in.Mailboxes) > 20 {
			return nil, badRequest("Give 1 to 20 mailboxes")
		}
		for _, n := range in.Mailboxes {
			if n.Password != "" {
				return nil, badRequest("Never pass a password. The user types it in Atrium")
			}
			if mail.NeedsForm(n) && len(in.Mailboxes) > 1 {
				return nil, badRequest("Gmail, IMAP and Microsoft mailboxes need a password or a sign-in from the user, so add those one at a time")
			}
			if n.Provider == mail.ProviderOWA {
				return nil, badRequest("The user has to add the web mail of an own server in Atrium, because of its address")
			}
			if n.Provider == mail.ProviderIMAP && n.IMAP == nil && n.SMTP == nil {
				// The person sees the servers in the form before typing a password.
				if g, err := s.Mail.Guess(r.Context(), n.Email); err == nil && g.Provider == n.Provider {
					n.IMAP, n.SMTP = g.IMAP, g.SMTP
				}
			}
			if err := mail.CheckNew(n); err != nil {
				return nil, err
			}
			if n.SessionOf != "" {
				owner, err := s.Mail.Mailbox(r.Context(), n.SessionOf)
				if err != nil {
					return nil, err
				}
				if owner.Provider != n.Provider {
					return nil, badRequest("A shared mailbox has the same provider as the mailbox whose sign-in it uses: " + owner.Provider)
				}
			}
			add := mail.New{Provider: n.Provider, Name: n.Name, Email: n.Email, Username: n.Username, IMAP: n.IMAP, SMTP: n.SMTP, SessionOf: n.SessionOf}
			if mail.NeedsForm(n) {
				add.Sender = n.Sender // everybody who gets mail sees that name, and only the form shows it first
			}
			ask.Mailboxes = append(ask.Mailboxes, add)
		}
	case agent.ActionMailRemove:
		box, err := s.Mail.Mailbox(r.Context(), in.MailboxID)
		if err != nil {
			return nil, err
		}
		ask.MailboxID = box.ID
	default:
		return nil, badRequest("The action is mail_add or mail_remove")
	}
	out, err := s.agentRequests.Add(ask)
	if errors.Is(err, agent.ErrTooMany) {
		return nil, badRequest(sentence(err.Error()))
	}
	return out, err
}

// acceptAgentMail does what the person just agreed to: exactly what the core stored when it was
// asked, so nothing can change between the question and the answer.
func (s *Server) acceptAgentMail(ctx context.Context, id string) (any, error) {
	ask, err := s.agentRequests.Get(id)
	if err != nil {
		return agentResult(ask, err)
	}
	if ask.Action == agent.ActionMailAdd && mail.NeedsForm(ask.Mailboxes[0]) {
		// The app shows the form for the password or the sign-in, and reports when it is done.
		return agentResult(s.agentRequests.Set(id, agent.StatusAccepted, ""))
	}
	if ask, err = s.agentRequests.Take(id); err != nil {
		return agentResult(ask, err)
	}
	ctx = context.WithoutCancel(ctx)
	switch ask.Action {
	case agent.ActionMailSend:
		var box mail.Mailbox
		if box, err = s.Mail.Mailbox(ctx, ask.MailboxID); err == nil {
			err = s.sendAgreed(ctx, ask, box)
		}
	case agent.ActionMailRemove:
		err = s.Mail.Remove(ctx, ask.MailboxID)
	case agent.ActionMailAdd:
		for _, n := range ask.Mailboxes {
			if _, addErr := s.Mail.Add(ctx, n); addErr != nil && !errors.Is(addErr, mail.ErrDuplicate) {
				err = errors.Join(err, addErr)
			}
		}
	default:
		err = s.acceptMailExtra(ctx, ask)
	}
	if err != nil {
		return agentResult(s.agentRequests.Fail(id, sentence(firstLine(err))))
	}
	return agentResult(s.agentRequests.Set(id, agent.StatusDone, ""))
}
