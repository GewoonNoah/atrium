package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// The mail functions around reading and sending: planned mail, snoozing, reminders, rules, mailing
// lists, people, files, templates and the overview. See docs/api-mail.md.

// These answer the app and an agent in the same way.

func (s *Server) mailSnooze(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs   []string `json:"ids"`
		Until int64    `json:"until"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if in.Until == 0 {
		return ok(s.Mail.Unsnooze(r.Context(), in.IDs))
	}
	return ok(s.Mail.Snooze(r.Context(), in.IDs, in.Until))
}

func ok(err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return map[string]bool{"ok": true}, nil
}

func (s *Server) mailFollow(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		MessageID string `json:"message_id"`
		Days      int    `json:"days"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	if id := r.PathValue("id"); id != "" {
		return s.Mail.Refollow(r.Context(), id, in.Days)
	}
	return s.Mail.Follow(r.Context(), in.MessageID, in.Days)
}

func (s *Server) mailUnfollow(_ http.ResponseWriter, r *http.Request) (any, error) {
	return ok(s.Mail.Unfollow(r.Context(), r.PathValue("id")))
}

// decodeRule reads a rule. It works right away unless it says otherwise.
func decodeRule(w http.ResponseWriter, r *http.Request) (mail.Rule, error) {
	var in struct {
		mail.Rule
		Enabled *bool `json:"enabled"`
	}
	err := decode(w, r, &in)
	in.Rule.Enabled = in.Enabled == nil || *in.Enabled
	if id := r.PathValue("id"); id != "" {
		in.ID = id
	}
	return in.Rule, err
}

func (s *Server) mailTryRule(w http.ResponseWriter, r *http.Request) (any, error) {
	rule, err := decodeRule(w, r)
	if err != nil {
		return nil, err
	}
	return s.Mail.TryRule(r.Context(), rule)
}

func (s *Server) mailUndoRules(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Log    []int64 `json:"log"`
		RuleID string  `json:"rule_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	n, err := s.Mail.UndoRules(r.Context(), in.Log, in.RuleID)
	return map[string]int{"undone": n}, err
}

func (s *Server) mailPeople(_ http.ResponseWriter, r *http.Request) (any, error) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	return s.Mail.Suggest(r.Context(), r.URL.Query().Get("q"), limit)
}

func (s *Server) mailFiles(_ http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	number := func(name string) int64 { n, _ := strconv.ParseInt(q.Get(name), 10, 64); return n }
	limit, _ := strconv.Atoi(q.Get("limit"))
	return s.Mail.Files(r.Context(), mail.FileQuery{
		Text: q.Get("q"), Kind: q.Get("kind"), From: q.Get("from"), MailboxID: q.Get("mailbox"), After: number("after"), Until: number("until"),
		Before: number("before"), BeforeID: q.Get("before_id"), Limit: limit,
	})
}

func (s *Server) mailConversation(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Mail.Conversation(r.Context(), r.PathValue("id"), r.URL.Query().Get("server") == "1")
}

// signatureChange is another signature for a mailbox.
type signatureChange struct {
	Text      *string         `json:"text"`
	Formatted *bool           `json:"formatted"` // false takes the formatting away
	Picture   json.RawMessage `json:"picture"`   // left out it stays, null takes it away
	HTML      *string         `json:"html"`      // one with formatting, from the editor of the app
	// FromMail is a mail that the person sent, to take the signature of. StartsWith is how its
	// first line starts.
	FromMail   string `json:"from_mail_id"`
	StartsWith string `json:"starts_with"`
}

func decodeSignature(w http.ResponseWriter, r *http.Request, forAgent bool) (in signatureChange, err error) {
	switch err = decodeLarge(w, r, &in); {
	case err != nil:
		return in, err
	case forAgent && in.HTML != nil:
		return in, badRequest("Only the user can change the formatting, in Atrium under Mail, Signatures and templates")
	case in.HTML != nil && (in.FromMail != "" || in.Text != nil || in.Formatted != nil || len(in.Picture) > 0):
		return in, badRequest("Give html alone: the text and the pictures are in it")
	case in.FromMail != "" && (in.Text != nil || len(in.Picture) > 0):
		return in, badRequest("Give a text or a mail to take the signature of, not both")
	case forAgent && len(in.Picture) > 0:
		// It could be talked into putting any picture on the computer under every mail.
		return in, badRequest("Only the user can choose the picture, in Atrium under Mail, Signatures and templates")
	}
	return in, nil
}

// agentSignature changes a signature for an agent. It goes out under every mail that the person sends
// from then on, so it asks like sending does, and stores exactly what was shown.
func (s *Server) agentSignature(w http.ResponseWriter, r *http.Request) (any, error) {
	if s.Agent.MailLevel() == agent.MailFull {
		return s.mailSignature(w, r)
	}
	ctx, id := r.Context(), r.PathValue("id")
	in, err := decodeSignature(w, r, true)
	if err != nil {
		return nil, err
	}
	now, err := s.Mail.Signature(ctx, id)
	if err != nil {
		return nil, err
	}
	next := agent.Signature{Text: now.Text, Was: now.Full()}
	switch {
	case in.FromMail != "":
		found, err := s.Mail.FindSignature(ctx, id, in.FromMail, in.StartsWith)
		if err != nil {
			return nil, err
		}
		_, pictures := found.Nodes()
		next.Text, next.HTML, next.Pictures = found.Text, found.HTML, len(pictures)
	case in.Text != nil:
		if next.Text, err = mail.CheckSignature(*in.Text); err != nil {
			return nil, err
		}
	}
	if next.HTML == "" {
		next.Keep = in.Formatted == nil || *in.Formatted
		if next.Text == now.Text && (next.Keep || now.HTML == "") {
			return s.signatureNow(ctx, id, true) // nothing changes
		}
		if now.Picture != nil {
			next.Pictures = 1 // it stays
		}
	}
	return s.askPerson(agent.Request{Action: agent.ActionMailSignature, MailboxID: id, Signature: &next})
}

func (s *Server) keepSignature(ctx context.Context, id string, next agent.Signature) error {
	if next.HTML != "" {
		return s.Mail.FormattedSignature(ctx, id, next.Text, next.HTML)
	}
	if !next.Keep {
		if err := s.Mail.PlainSignature(ctx, id); err != nil {
			return err
		}
	}
	return s.Mail.SetSignature(ctx, id, next.Text)
}

func (s *Server) mailSignature(w http.ResponseWriter, r *http.Request) (any, error) {
	ctx, id := r.Context(), r.PathValue("id")
	forAgent := strings.HasPrefix(r.URL.Path, "/v1/agent/")
	if r.Method == http.MethodPut {
		in, err := decodeSignature(w, r, forAgent)
		if err != nil {
			return nil, err
		}
		if in.FromMail != "" {
			if err := s.Mail.SignatureFromMail(ctx, id, in.FromMail, in.StartsWith); err != nil {
				return nil, err
			}
			return s.signatureNow(ctx, id, forAgent)
		}
		if in.HTML != nil {
			if err := s.Mail.EditSignature(ctx, id, *in.HTML); err != nil {
				return nil, err
			}
			return s.signatureNow(ctx, id, forAgent)
		}
		if in.Formatted != nil && !*in.Formatted {
			if err := s.Mail.PlainSignature(ctx, id); err != nil {
				return nil, err
			}
		}
		if len(in.Picture) > 0 {
			var p *mail.Picture
			if err := json.Unmarshal(in.Picture, &p); err != nil {
				return nil, badRequest("Invalid picture")
			}
			if err := s.Mail.SetSignaturePicture(ctx, id, p); err != nil {
				return nil, err
			}
		}
		if in.Text != nil {
			if err := s.Mail.SetSignature(ctx, id, *in.Text); err != nil {
				return nil, err
			}
		}
	}
	return s.signatureNow(ctx, id, forAgent)
}

func (s *Server) mailSignatureFromSent(_ http.ResponseWriter, r *http.Request) (any, error) {
	if err := s.Mail.SignatureFromSent(r.Context(), r.PathValue("id")); err != nil {
		return nil, err
	}
	return s.signatureNow(r.Context(), r.PathValue("id"), false)
}

// signatureFrame shows a signature with formatting the way the mail has it.
func (s *Server) signatureFrame(w http.ResponseWriter, r *http.Request) {
	signature, err := s.Mail.Signature(r.Context(), r.PathValue("id"))
	if err != nil || signature.HTML == "" {
		http.Error(w, "There is no signature with formatting", http.StatusNotFound)
		return
	}
	s.writeFrame(w, signature.HTML, "data:", "", false)
}

func (s *Server) signatureNow(ctx context.Context, id string, forAgent bool) (any, error) {
	signature, err := s.Mail.Signature(ctx, id)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"text": signature.Text, "full": signature.Full()}
	if !forAgent {
		out["rich"] = true     // this core sends mail with formatting, see Outgoing.HTML
		out["editable"] = true // it takes html for the signature too
		out["signs"] = true    // it sends the signature of the editor from a web mailbox, see Outgoing.Signed
	}
	if signature.HTML != "" {
		out["formatted"] = true
		if !forAgent {
			out["html"] = signature.HTML
		}
		if _, pictures := signature.Nodes(); len(pictures) > 0 {
			out["pictures"] = len(pictures)
		}
	}
	if signature.Picture != nil && forAgent {
		out["picture"] = signature.Picture.Name
	} else if signature.Picture != nil {
		out["picture"] = signature.Picture
	}
	return out, nil
}

func (s *Server) mailSaveTemplate(w http.ResponseWriter, r *http.Request) (any, error) {
	var in mail.Template
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	in.ID = r.PathValue("id")
	return s.Mail.SaveTemplate(r.Context(), in)
}

func (s *Server) mailFillTemplate(w http.ResponseWriter, r *http.Request) (any, error) {
	var in mail.Fill
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.Mail.FillTemplate(r.Context(), r.PathValue("id"), in)
}

// mailReading are the routes that only read, under a prefix.
func (s *Server) mailReading(prefix string, route func(string, handlerFunc)) {
	route("GET "+prefix+"/overview", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.Overview(r.Context()) })
	route("GET "+prefix+"/outbox", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		list, err := s.Mail.Outbox(r.Context())
		// The pictures are in it, and a list needs only the text.
		for i := range list {
			list[i].Mail.HTML = ""
		}
		return list, err
	})
	route("GET "+prefix+"/snoozed", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.Snoozed(r.Context()) })
	route("GET "+prefix+"/followups", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.FollowUps(r.Context()) })
	route("GET "+prefix+"/rules", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.Rules(r.Context()) })
	route("GET "+prefix+"/rules/log", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.RuleLog(r.Context()) })
	route("POST "+prefix+"/rules/try", s.mailTryRule)
	route("GET "+prefix+"/newsletters", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Newsletters(r.Context(), r.URL.Query().Get("mailbox"))
	})
	route("GET "+prefix+"/messages/{id}/insight", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		if r.URL.Query().Get("peek") == "1" {
			return s.Mail.Glance(r.Context(), r.PathValue("id"))
		}
		return s.Mail.Insight(r.Context(), r.PathValue("id"))
	})
	route("GET "+prefix+"/messages/{id}/conversation", s.mailConversation)
	route("GET "+prefix+"/messages/{id}/invite", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Invite(r.Context(), r.PathValue("id"))
	})
	route("GET "+prefix+"/people", s.mailPeople)
	route("GET "+prefix+"/people/{email}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Person(r.Context(), r.PathValue("email"))
	})
	route("GET "+prefix+"/files", s.mailFiles)
	route("GET "+prefix+"/mailboxes/{id}/signature", s.mailSignature)
	route("GET "+prefix+"/templates", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.Templates(r.Context()) })
	route("POST "+prefix+"/templates/{id}/fill", s.mailFillTemplate)
}

// mailChanging are the routes that change something that the person can change back, and that sends
// nothing.
func (s *Server) mailChanging(prefix string, route func(string, handlerFunc)) {
	route("POST "+prefix+"/snooze", s.mailSnooze)
	route("POST "+prefix+"/followups", s.mailFollow)
	route("PATCH "+prefix+"/followups/{id}", s.mailFollow)
	route("DELETE "+prefix+"/followups/{id}", s.mailUnfollow)
	route("POST "+prefix+"/rules/undo", s.mailUndoRules)
	route("PUT "+prefix+"/rules/order", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			IDs []string `json:"ids"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return ok(s.Mail.OrderRules(r.Context(), in.IDs))
	})
	route("POST "+prefix+"/templates", s.mailSaveTemplate)
	route("PUT "+prefix+"/templates/{id}", s.mailSaveTemplate)
	route("DELETE "+prefix+"/templates/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return ok(s.Mail.RemoveTemplate(r.Context(), r.PathValue("id")))
	})
}

func (s *Server) mailExtraRoutes(route func(string, handlerFunc)) {
	s.mailReading("/v1/mail", route)
	s.mailChanging("/v1/mail", route)
	route("PUT /v1/mail/mailboxes/{id}/signature", s.mailSignature)
	// Not for agents: it puts pictures under every mail.
	route("POST /v1/mail/mailboxes/{id}/signature/sent", s.mailSignatureFromSent)

	route("POST /v1/mail/outbox", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			mail.Outgoing
			SendAt int64 `json:"send_at"`
		}
		if err := decodeLarge(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.Schedule(r.Context(), in.Outgoing, in.SendAt)
	})
	route("GET /v1/mail/outbox/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.OutboxItem(r.Context(), r.PathValue("id"))
	})
	route("PATCH /v1/mail/outbox/{id}", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in mail.PlannedPatch
		if err := decodeLarge(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.ChangePlanned(r.Context(), r.PathValue("id"), in)
	})
	route("DELETE /v1/mail/outbox/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return ok(s.Mail.CancelPlanned(r.Context(), r.PathValue("id"), r.URL.Query().Get("draft") == "1"))
	})
	route("POST /v1/mail/outbox/{id}/send", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		// With rev it only sends the version that was on the screen: an agent can change a mail too.
		rev, err := strconv.ParseInt(cmp.Or(r.URL.Query().Get("rev"), "0"), 10, 64)
		if err != nil {
			return nil, badRequest("rev is a number")
		}
		return ok(s.Mail.SendPlanned(r.Context(), r.PathValue("id"), rev))
	})

	saveRule := func(w http.ResponseWriter, r *http.Request) (any, error) {
		rule, err := decodeRule(w, r)
		if err != nil {
			return nil, err
		}
		if r.Method == http.MethodPost {
			rule.ID = ""
		}
		return s.Mail.SaveRule(r.Context(), rule)
	}
	route("POST /v1/mail/rules", saveRule)
	route("PUT /v1/mail/rules/{id}", saveRule)
	route("DELETE /v1/mail/rules/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return ok(s.Mail.RemoveRule(r.Context(), r.PathValue("id")))
	})

	route("GET /v1/mail/messages/{id}/unsubscribe", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.PlanLeave(r.Context(), r.PathValue("id"))
	})
	route("POST /v1/mail/messages/{id}/unsubscribe", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Leave(r.Context(), r.PathValue("id"), "")
	})
	route("POST /v1/mail/messages/{id}/invite", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in inviteAnswer
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.AnswerInvite(r.Context(), r.PathValue("id"), in.Answer, in.Lang, in.Again)
	})
}

type inviteAnswer struct {
	Answer string `json:"answer"`
	Lang   string `json:"lang"`
	Again  bool   `json:"again"` // the person saw that it may have been sent already
}

// decodeLarge is for a body with files.
func decodeLarge(w http.ResponseWriter, r *http.Request, v any) error {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxMailBody)).Decode(v); err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return badRequest("The files are larger than 25 MB together, which most mail servers refuse")
		}
		return badRequest("Invalid JSON body")
	}
	return nil
}

// --- for agents -------------------------------------------------------------

// ownMail refuses ids of web mailboxes with words that help.
func ownMail(fn handlerFunc) handlerFunc {
	return func(w http.ResponseWriter, r *http.Request) (any, error) {
		if _, _, web := mail.SplitWebID(r.PathValue("id")); web {
			return nil, badRequest("This works for Gmail and IMAP mailboxes only, not for a web mailbox")
		}
		return fn(w, r)
	}
}

func (s *Server) agentMailExtra(route func(string, handlerFunc), needs func(string, handlerFunc) handlerFunc) {
	const reading, changing = "read ask full", "ask full"
	s.mailReading("/v1/agent/mail", func(pattern string, fn handlerFunc) { route(pattern, needs(reading, ownMail(fn))) })
	s.mailChanging("/v1/agent/mail", func(pattern string, fn handlerFunc) { route(pattern, needs(changing, fn)) })

	route("PUT /v1/agent/mail/mailboxes/{id}/signature", needs(changing, s.agentSignature))
	route("POST /v1/agent/mail/outbox", needs(changing, s.agentPlan))
	route("PATCH /v1/agent/mail/outbox/{id}", needs(changing, s.agentReplan))
	route("POST /v1/agent/mail/prepared", needs(changing, s.agentPrepare))
	route("PATCH /v1/agent/mail/prepared/{id}", needs(changing, s.agentPrepareAgain))
	route("DELETE /v1/agent/mail/outbox/{id}", needs(changing, func(_ http.ResponseWriter, r *http.Request) (any, error) {
		// The text stays with the drafts: an agent does not throw away what somebody wrote.
		return ok(s.Mail.CancelPlanned(r.Context(), r.PathValue("id"), true))
	}))
	// These ask at every level: they go on working after the agent is gone, or tell a stranger that
	// the address is read.
	route("POST /v1/agent/mail/rules", needs(changing, s.agentRule))
	route("DELETE /v1/agent/mail/rules/{id}", needs(changing, func(_ http.ResponseWriter, r *http.Request) (any, error) {
		rule, err := s.Mail.Rule(r.Context(), r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		return s.askPerson(agent.Request{Action: agent.ActionMailRuleRemove, MailboxID: rule.MailboxID, Rule: rule})
	}))
	route("POST /v1/agent/mail/messages/{id}/unsubscribe", needs(changing, ownMail(func(_ http.ResponseWriter, r *http.Request) (any, error) {
		plan, err := s.Mail.PlanLeave(r.Context(), r.PathValue("id"))
		if err != nil || plan.Way == mail.LeaveWeb {
			return plan, err // the person has to open that page, so there is nothing to agree to
		}
		return s.askPerson(agent.Request{Action: agent.ActionMailLeave, MailboxID: plan.MailboxID, Leave: plan})
	})))
	route("POST /v1/agent/mail/messages/{id}/invite", needs(changing, ownMail(s.agentAnswerInvite)))
}

// agentAnswerInvite answers an invitation. That is sending a mail, so it asks like sending does. One
// that may have gone out already is for the person.
func (s *Server) agentAnswerInvite(w http.ResponseWriter, r *http.Request) (any, error) {
	var in inviteAnswer
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	inv, err := s.Mail.Invite(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if err = inv.CheckAnswer(in.Answer); err != nil {
		return nil, err
	}
	if a := inv.Answer; a != nil && !a.Older && a.Said == in.Answer {
		if a.State != "sent" {
			return nil, badRequest("This answer may have been sent already. Ask the user to look at it in Atrium")
		}
		return map[string]any{"status": "sent", "invite": inv}, nil // it does not go out twice
	}
	if s.Agent.MailLevel() != agent.MailFull {
		return s.askPerson(agent.Request{Action: agent.ActionMailInvite, MailboxID: inv.MailboxID, Invite: inv, Answer: in.Answer, Lang: in.Lang})
	}
	if !s.mailSent.take(time.Now()) {
		return nil, tooMuchMail()
	}
	inv, err = s.Mail.AnswerInvite(r.Context(), inv.MessageID, in.Answer, in.Lang, false)
	return map[string]any{"status": "sent", "invite": inv}, err
}

func (s *Server) askPerson(ask agent.Request) (any, error) {
	out, err := s.agentRequests.Add(ask)
	if errors.Is(err, agent.ErrTooMany) {
		return nil, badRequest(sentence(err.Error()))
	}
	return out, err
}

// agentPlan is agentSend for later.
func (s *Server) agentPlan(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		mail.Outgoing
		SendAt int64 `json:"send_at"`
	}
	if err := decodeLarge(w, r, &in); err != nil {
		return nil, err
	}
	if in.SendAt <= time.Now().UnixMilli() {
		return nil, badRequest("Give a send_at in the future, or use send_mail")
	}
	out, box, err := s.checkAgentMail(r.Context(), in.Outgoing, false)
	if err != nil {
		return nil, err
	}
	if out, err = s.finished(r.Context(), out, box, false); err != nil {
		return nil, err
	}
	if !s.sendsAlone(out) {
		ask, err := s.askToSend(r.Context(), out, box)
		if err != nil {
			return nil, err
		}
		ask.SendAt = in.SendAt
		return s.askPerson(ask)
	}
	if !s.mailSent.take(time.Now()) {
		return nil, tooMuchMail()
	}
	plan, err := s.Mail.Schedule(r.Context(), out, in.SendAt)
	return map[string]any{"status": "planned", "mail": plan}, err
}

// agentPrepare puts a mail ready in the outbox, where the person can read and change it. It sends
// nothing: that is up to the person, or to agentReplan.
func (s *Server) agentPrepare(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		mail.Outgoing
		ReplyAll bool  `json:"reply_all"`
		Quote    *bool `json:"quote"`
	}
	if err := decodeLarge(w, r, &in); err != nil {
		return nil, err
	}
	ctx, out := r.Context(), in.Outgoing
	if _, _, web := mail.SplitWebID(out.ReplyTo); !web && out.ReplyTo != "" && len(out.To)+len(out.Cc)+len(out.Bcc) == 0 {
		if err := s.addressAnswer(ctx, &out, in.ReplyAll); err != nil {
			return nil, err
		}
	}
	out, box, err := s.checkAgentMail(ctx, out, true)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(out.Subject+out.Text) == "" && len(out.Files) == 0 {
		return nil, badRequest("Give a subject or a text")
	}
	if out, err = s.finished(ctx, out, box, in.Quote == nil || *in.Quote); err != nil {
		return nil, err
	}
	p, err := s.Mail.Prepare(ctx, out)
	if err != nil {
		return nil, err
	}
	var by any // the page of a web mailbox adds its own
	if box.Kind != mail.KindWeb {
		if by, err = s.signedBy(ctx, box.ID); err != nil {
			return nil, err
		}
	}
	return withSignature(prepared(p), by), nil
}

// prepared is what an agent hears about a mail in review, with the text as it is now.
func prepared(p *mail.Planned) map[string]any {
	done := draftSaved(p.Mail, p.ID)
	done["status"], done["rev"], done["text"], done["files"] = "ready to look at", p.Rev, p.Mail.Text, p.Files
	return done
}

// agentPrepareAgain changes a mail in review. What is left out stays. The rev says which version the
// agent read, so that it never writes over what the person changed.
func (s *Server) agentPrepareAgain(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		mail.Outgoing
		Rev int64 `json:"rev"`
	}
	if err := decodeLarge(w, r, &in); err != nil {
		return nil, err
	}
	ctx := r.Context()
	p, err := s.Mail.OutboxItem(ctx, r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if in.Rev != p.Rev {
		return nil, badRequest("This mail is not as you last read it: the user may have changed it. Read it again with list_planned_mail, keep what the user changed, and give the rev that is there")
	}
	if in.MailboxID != "" && in.MailboxID != p.MailboxID {
		return nil, badRequest("That mail goes out from another mailbox. Prepare a new one, and cancel this one")
	}
	if in.ReplyTo != "" || in.Forward != "" {
		return nil, badRequest("Leave out reply_to_id and forward_id: the mail keeps what it answers or forwards")
	}
	out := p.Mail
	if len(in.To)+len(in.Cc)+len(in.Bcc) > 0 {
		out.To, out.Cc, out.Bcc = in.To, in.Cc, in.Bcc
	}
	out.Subject = cmp.Or(in.Subject, out.Subject)
	if strings.TrimSpace(in.Text) != "" {
		// The formatting is that of the old text, and so is what was done with the signature in it.
		out.Text, out.HTML, out.Signed, out.SignEdited = in.Text, "", false, false
		box, err := s.Mail.Mailbox(ctx, p.MailboxID)
		if err != nil {
			return nil, err
		}
		if box.Kind != mail.KindWeb {
			signature, err := s.Mail.Signature(ctx, box.ID)
			if err != nil {
				return nil, err
			}
			out.Text = signature.Under(out.Text)
		}
	}
	out.Files = in.Files
	if p, err = s.Mail.ChangePlanned(ctx, p.ID, mail.PlannedPatch{Mail: &out, Rev: in.Rev, Review: true}); err != nil {
		return nil, err
	}
	return prepared(p), nil
}

func tooMuchMail() error {
	return badRequest("That is more than 30 mails in an hour. Ask the user to go on by hand")
}

// agentReplan gives a planned mail another time, or sends it now. That is sending, so it asks like
// sending does.
func (s *Server) agentReplan(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		SendAt int64 `json:"send_at"` // 0 is now
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	p, err := s.Mail.OutboxItem(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	if in.SendAt != 0 && in.SendAt <= time.Now().UnixMilli() {
		return nil, badRequest("Give a send_at in the future, or leave it out to send now")
	}
	if _, err = s.Mail.Validate(r.Context(), p.Mail, false); err != nil {
		return nil, err // no question about a mail that cannot go out yet
	}
	shown := p.Mail
	shown.HTML = ""
	ask := agent.Request{Action: agent.ActionMailSend, MailboxID: p.MailboxID, Mail: &shown, MailFiles: p.Files, SendAt: in.SendAt, OutboxID: p.ID, OutboxRev: p.Rev}
	// Sending again what was maybe sent is never up to an agent, and neither are files: it can have
	// added those itself.
	if s.Agent.MailLevel() != agent.MailFull || p.State == mail.OutUnsure || len(p.Files) > 0 {
		return s.askPerson(ask)
	}
	if !s.mailSent.take(time.Now()) {
		return nil, tooMuchMail()
	}
	if err = s.sendAgreed(r.Context(), ask, mail.Mailbox{}); err != nil {
		return nil, err
	}
	return map[string]any{"status": map[bool]string{true: "sent", false: "planned"}[in.SendAt == 0]}, nil
}

// sendAgreed sends what the person agreed to, now or at the time that was shown.
func (s *Server) sendAgreed(ctx context.Context, ask agent.Request, box mail.Mailbox) error {
	switch {
	case ask.OutboxID != "" && ask.SendAt == 0:
		return s.Mail.SendPlanned(ctx, ask.OutboxID, ask.OutboxRev)
	case ask.OutboxID != "":
		_, err := s.Mail.ChangePlanned(ctx, ask.OutboxID, mail.PlannedPatch{SendAt: &ask.SendAt, Rev: ask.OutboxRev})
		return err
	case ask.SendAt != 0:
		_, err := s.Mail.Schedule(ctx, *ask.Send, ask.SendAt)
		return err
	}
	_, err := s.sendMail(ctx, *ask.Send, box)
	return err
}

func (s *Server) agentRule(w http.ResponseWriter, r *http.Request) (any, error) {
	rule, err := decodeRule(w, r)
	if err != nil {
		return nil, err
	}
	if rule.ID != "" {
		if _, err = s.Mail.Rule(r.Context(), rule.ID); err != nil {
			return nil, err
		}
	}
	if rule.MailboxID == "" && mail.Limited(r.Context()) {
		return nil, badRequest("Give the mailbox_id. A rule for all mailboxes would also work in the ones that the user does not share with you")
	}
	if rule, err = s.Mail.CheckRule(r.Context(), rule); err != nil {
		return nil, err
	}
	trial, err := s.Mail.TryRule(r.Context(), rule)
	if err != nil {
		return nil, err
	}
	return s.askPerson(agent.Request{Action: agent.ActionMailRule, MailboxID: rule.MailboxID, Rule: &rule, RuleHits: &trial.Hits})
}

// acceptMailExtra does what the person just agreed to.
func (s *Server) acceptMailExtra(ctx context.Context, ask agent.Request) error {
	var err error
	switch ask.Action {
	case agent.ActionMailRule:
		_, err = s.Mail.SaveRule(ctx, *ask.Rule)
	case agent.ActionMailRuleRemove:
		err = s.Mail.RemoveRule(ctx, ask.Rule.ID)
	case agent.ActionMailLeave:
		_, err = s.Mail.Leave(ctx, ask.Leave.MessageID, ask.Leave.Way)
	case agent.ActionMailInvite:
		_, err = s.Mail.AnswerInvite(ctx, ask.Invite.MessageID, ask.Answer, ask.Lang, false)
	case agent.ActionMailSignature:
		err = s.keepSignature(ctx, ask.MailboxID, *ask.Signature)
	case agent.ActionMailFolderRemove:
		err = s.Mail.RemoveFolder(ctx, ask.MailboxID, *ask.Folder)
	default:
		err = errors.New("Atrium does not know this request")
	}
	return err
}
