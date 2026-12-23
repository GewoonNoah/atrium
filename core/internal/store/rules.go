package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/IAMichan/atrium/core/internal/model"
)

// Rules and words look at each new message of somebody else, right after it was stored. They are
// here and not in the app, so they also work while no window is open, and a phone hears the same.

const (
	maxChatRules    = 100
	maxChatRuleLog  = 200
	maxRuleWords    = 50
	maxAlertWords   = 100
	maxWordLength   = 100
	ruleTrialLook   = 3000 // messages a trial looks at
	ruleTrialShown  = 20
	alertWordsState = "alert_words"
)

// InvalidRule says in words what is wrong with a rule.
type InvalidRule struct{ msg string }

func (e *InvalidRule) Error() string { return e.msg }

func invalidRule(format string, args ...any) error {
	return &InvalidRule{fmt.Sprintf(format, args...)}
}

// judging is what is looked at for each message, kept in memory.
type judging struct {
	rules []model.ChatRule
	words []string // as typed
}

func (s *Store) judging(ctx context.Context) (*judging, error) {
	if j := s.judge.Load(); j != nil {
		return j, nil
	}
	s.judgeMu.Lock() // so a change that is being saved is not missed
	defer s.judgeMu.Unlock()
	rules, err := s.chatRules(ctx, s.w)
	if err != nil {
		return nil, err
	}
	words, err := s.alertWords(ctx, s.w)
	if err != nil {
		return nil, err
	}
	j := &judging{rules: slices.DeleteFunc(rules, func(r model.ChatRule) bool { return !r.Enabled }), words: words}
	s.judge.Store(j)
	return j, nil
}

// judgeChanged is called while judgeMu is held.
func (s *Store) judgeChanged() {
	s.judge.Store(nil)
	s.emit("rules.updated", map[string]string{})
}

// --- words --------------------------------------------------------------------

// AlertWords lists the words that always notify.
func (s *Store) AlertWords(ctx context.Context) ([]string, error) { return s.alertWords(ctx, s.r) }

func (s *Store) alertWords(ctx context.Context, db *sql.DB) ([]string, error) {
	var raw string
	err := db.QueryRowContext(ctx, `SELECT value FROM core_state WHERE name = ?`, alertWordsState).Scan(&raw)
	words := []string{}
	if errors.Is(err, sql.ErrNoRows) {
		return words, nil
	}
	if err == nil {
		err = json.Unmarshal([]byte(raw), &words)
	}
	return words, err
}

// SetAlertWords replaces them. It answers with the list as it was kept.
func (s *Store) SetAlertWords(ctx context.Context, words []string) ([]string, error) {
	clean, err := cleanWords(words, maxAlertWords)
	if err != nil {
		return nil, err
	}
	value := ""
	if len(clean) > 0 {
		raw, _ := json.Marshal(clean)
		value = string(raw)
	}
	s.judgeMu.Lock()
	defer s.judgeMu.Unlock()
	if err = s.SetCoreState(ctx, alertWordsState, value); err != nil {
		return nil, err
	}
	s.judgeChanged()
	return clean, nil
}

func cleanWords(words []string, most int) ([]string, error) {
	clean := []string{}
	for _, w := range words {
		w = strings.Join(strings.Fields(w), " ")
		if w == "" || slices.ContainsFunc(clean, func(c string) bool { return strings.EqualFold(c, w) }) {
			continue
		}
		if utf8.RuneCountInString(w) > maxWordLength {
			return nil, invalidRule("Use words of at most %d characters", maxWordLength)
		}
		clean = append(clean, w)
	}
	if len(clean) > most {
		return nil, invalidRule("Use at most %d words", most)
	}
	return clean, nil
}

// wordIn finds one of the words as a whole word: "Jan" is not in "January".
func wordIn(words []string, text string) string {
	low := strings.ToLower(text)
	for _, w := range words {
		want := strings.ToLower(w)
		for from := 0; ; {
			i := strings.Index(low[from:], want)
			if i < 0 {
				break
			}
			start, end := from+i, from+i+len(want)
			before, _ := utf8.DecodeLastRuneInString(low[:start])
			after, _ := utf8.DecodeRuneInString(low[end:])
			first, _ := utf8.DecodeRuneInString(want)
			last, _ := utf8.DecodeLastRuneInString(want)
			if !(partOfWord(before) && partOfWord(first)) && !(partOfWord(after) && partOfWord(last)) {
				return w
			}
			from = end
		}
	}
	return ""
}

func partOfWord(r rune) bool {
	return r != utf8.RuneError && (unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_')
}

// --- rules --------------------------------------------------------------------

// ChatRules lists the rules in the order in which they work.
func (s *Store) ChatRules(ctx context.Context) ([]model.ChatRule, error) {
	return s.chatRules(ctx, s.r)
}

func (s *Store) chatRules(ctx context.Context, db *sql.DB) ([]model.ChatRule, error) {
	rows, err := db.QueryContext(ctx, `SELECT id, enabled, rule FROM chat_rules ORDER BY position, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.ChatRule{}
	for rows.Next() {
		var id, raw string
		var on bool
		var r model.ChatRule
		if err = rows.Scan(&id, &on, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(raw), &r); err != nil {
			return nil, err
		}
		r.ID, r.Enabled = id, on
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *Store) checkChatRule(ctx context.Context, r model.ChatRule) (model.ChatRule, error) {
	r.Name = strings.Join(strings.Fields(r.Name), " ")
	if utf8.RuneCountInString(r.Name) > 60 {
		return r, invalidRule("A name can be at most 60 characters")
	}
	w := &r.When
	for _, list := range []*[]string{&w.From, &w.Chat, &w.Text, &w.Networks, &w.Kinds} {
		clean, err := cleanWords(*list, maxRuleWords)
		if err != nil {
			return r, err
		}
		*list = clean
	}
	for _, k := range w.Kinds {
		if k != "dm" && k != "group" && k != model.KindChannel {
			return r, invalidRule("A kind of chat is dm, group or channel")
		}
	}
	if len(w.From)+len(w.Chat)+len(w.Text)+len(w.Networks)+len(w.Kinds) == 0 && w.HasFiles == nil {
		return r, invalidRule("Say for which messages this rule is")
	}
	t := r.Then
	if t.Notify != "" && t.Notify != model.NotifyAlways && t.Notify != model.NotifyNever {
		return r, invalidRule("The notification is never, always or empty")
	}
	if t == (model.ChatRuleThen{}) && !r.Stop {
		return r, invalidRule("Say what this rule does")
	}
	if t.Label != "" {
		if _, err := s.GetLabel(ctx, t.Label); err != nil {
			return r, invalidRule("That label is not there (any more)")
		}
	}
	if r.Name == "" {
		for _, list := range [][]string{w.From, w.Chat, w.Text} {
			if len(list) > 0 {
				r.Name = list[0]
				break
			}
		}
		if r.Name = truncate(r.Name, 59); r.Name == "" {
			r.Name = "Rule"
		}
	}
	return r, nil
}

func newRuleID() string {
	b := make([]byte, 9)
	_, _ = rand.Read(b)
	return "r" + hex.EncodeToString(b)
}

// SaveChatRule adds a rule at the end, or changes the one with this ID.
func (s *Store) SaveChatRule(ctx context.Context, r model.ChatRule) (*model.ChatRule, error) {
	r, err := s.checkChatRule(ctx, r)
	if err != nil {
		return nil, err
	}
	s.judgeMu.Lock()
	defer s.judgeMu.Unlock()
	list, err := s.chatRules(ctx, s.w)
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(list, func(o model.ChatRule) bool { return o.ID == r.ID })
	switch {
	case r.ID != "" && at < 0:
		return nil, ErrNotFound
	case r.ID == "" && len(list) >= maxChatRules:
		return nil, invalidRule("Atrium holds at most %d rules", maxChatRules)
	case r.ID == "":
		r.ID = newRuleID()
	}
	raw, _ := json.Marshal(r)
	if at < 0 {
		_, err = s.w.ExecContext(ctx, `INSERT INTO chat_rules (id, position, enabled, rule)
			VALUES (?, (SELECT COALESCE(MAX(position), 0) + 1 FROM chat_rules), ?, ?)`, r.ID, r.Enabled, string(raw))
	} else {
		_, err = s.w.ExecContext(ctx, `UPDATE chat_rules SET enabled = ?, rule = ? WHERE id = ?`, r.Enabled, string(raw), r.ID)
		old, _ := json.Marshal([]any{list[at].When, list[at].Then})
		if fresh, _ := json.Marshal([]any{r.When, r.Then}); err == nil && string(old) != string(fresh) {
			// Another rule now, so it may work again on chats where it was undone.
			_, err = s.w.ExecContext(ctx, `DELETE FROM chat_rule_kept WHERE rule_id = ?`, r.ID)
		}
	}
	if err != nil {
		return nil, err
	}
	s.judgeChanged()
	return &r, nil
}

// DeleteChatRule removes a rule. What it did stays, and stays in the log.
func (s *Store) DeleteChatRule(ctx context.Context, id string) error {
	s.judgeMu.Lock()
	defer s.judgeMu.Unlock()
	res, err := s.w.ExecContext(ctx, `DELETE FROM chat_rules WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	_, err = s.w.ExecContext(ctx, `DELETE FROM chat_rule_kept WHERE rule_id = ?`, id)
	s.judgeChanged()
	return err
}

// OrderChatRules puts the rules in this order; ones that are left out come after them.
func (s *Store) OrderChatRules(ctx context.Context, ids []string) error {
	s.judgeMu.Lock()
	defer s.judgeMu.Unlock()
	list, err := s.chatRules(ctx, s.w)
	if err != nil {
		return err
	}
	for _, r := range list {
		if !slices.Contains(ids, r.ID) {
			ids = append(ids, r.ID)
		}
	}
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for i, id := range ids {
		if _, err = tx.ExecContext(ctx, `UPDATE chat_rules SET position = ? WHERE id = ?`, i+1, id); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.judgeChanged()
	return nil
}

func containsAny(words []string, text string) bool {
	if len(words) == 0 {
		return true
	}
	text = strings.ToLower(text)
	return slices.ContainsFunc(words, func(w string) bool { return strings.Contains(text, strings.ToLower(w)) })
}

func ruleMatches(w model.ChatRuleWhen, c ruleChat, sender, text string, files bool) bool {
	if w.HasFiles != nil && *w.HasFiles != files ||
		len(w.Networks) > 0 && !slices.Contains(w.Networks, c.network) ||
		len(w.Kinds) > 0 && !slices.Contains(w.Kinds, c.kind) {
		return false
	}
	return containsAny(w.From, sender) && containsAny(w.Chat, c.title) && containsAny(w.Text, text)
}

type ruleChat struct{ network, kind, title string }

// judgeMessage runs the rules and words on a message that was just stored, changes its chat, and
// says what to do with the notification. Problems never keep the message itself back.
func (s *Store) judgeMessage(ctx context.Context, n NewMessage) *model.Alert {
	if n.IsMe || !n.CountUnread || n.Kind == "system" || n.Kind == "notice" {
		return nil
	}
	j, err := s.judging(ctx)
	if err != nil || len(j.rules)+len(j.words) == 0 {
		return nil
	}
	alert := ""
	if len(j.rules) > 0 {
		alert = s.runChatRules(ctx, j.rules, n)
	}
	// A word is chosen for what must not be missed, so it goes above a rule.
	if w := wordIn(j.words, n.Text); w != "" {
		return &model.Alert{Notify: model.NotifyAlways, Word: w}
	}
	if alert == "" {
		return nil
	}
	return &model.Alert{Notify: alert}
}

func (s *Store) runChatRules(ctx context.Context, rules []model.ChatRule, n NewMessage) (notify string) {
	chat, err := s.getChatW(ctx, n.ChatID)
	if err != nil || chat.Kind == model.KindStatus || chat.Request || chat.Blocked {
		return ""
	}
	about := ruleChat{chat.Network, chat.Kind, chat.Title}
	// Names of people can be better in the contacts than in the message.
	sender := n.SenderName
	var known string
	if s.w.QueryRowContext(ctx, `SELECT name FROM identities WHERE network = ? AND remote_id = ?`, chat.Network, n.SenderID).Scan(&known) == nil && known != "" {
		sender += "\n" + known
	}
	quiet := false
	for _, r := range rules {
		if !ruleMatches(r.When, about, sender, n.Text, len(n.Attachments) > 0) {
			continue
		}
		if r.Then.Notify != "" && notify == "" {
			notify = r.Then.Notify
		}
		quiet = s.applyChatRule(ctx, r, chat) || quiet
		if r.Stop {
			break
		}
	}
	if notify == "" && quiet {
		return model.NotifyNever
	}
	return notify
}

// applyChatRule does what was not done yet, and keeps chat up to date for the next rule. quiet says
// that the message went out of sight, so nobody expects a notification of it.
func (s *Store) applyChatRule(ctx context.Context, r model.ChatRule, chat *model.Chat) (quiet bool) {
	t := r.Then
	var kept bool
	if s.w.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM chat_rule_kept WHERE rule_id = ? AND chat_id = ?)`, r.ID, chat.ID).Scan(&kept) != nil {
		return false
	}
	if t.Read {
		_, _ = s.w.ExecContext(ctx, `UPDATE chats SET unread_count = 0, mentions = 0 WHERE id = ?`, chat.ID)
	}
	did := model.ChatRuleThen{
		Archive:     t.Archive && !chat.Archived,
		Mute:        t.Mute && !IsMuted(chat),
		LowPriority: t.LowPriority && !chat.LowPriority,
	}
	if t.Label != "" && !slices.Contains(chat.Labels, t.Label) {
		did.Label = t.Label
	}
	if kept {
		return t.Read // a person took the rest back in this chat
	}
	quiet = t.Read || t.Archive || t.Mute || t.LowPriority
	if did == (model.ChatRuleThen{}) || s.changeByRule(ctx, chat.ID, did, true) != nil {
		return quiet
	}
	chat.Archived = chat.Archived || did.Archive
	chat.LowPriority = chat.LowPriority || did.LowPriority
	if did.Mute {
		chat.MutedUntil = -1
	}
	if did.Label != "" {
		chat.Labels = append(chat.Labels, did.Label)
	}
	raw, _ := json.Marshal(did)
	_, _ = s.w.ExecContext(ctx, `INSERT INTO chat_rule_log (at, rule_id, rule_name, chat_id, did) VALUES (?, ?, ?, ?, ?)`, now(), r.ID, r.Name, chat.ID, string(raw))
	_, _ = s.w.ExecContext(ctx, `DELETE FROM chat_rule_log WHERE n <= (SELECT MAX(n) FROM chat_rule_log) - ?`, maxChatRuleLog)
	s.emit("rules.updated", map[string]string{})
	return quiet
}

func (s *Store) changeByRule(ctx context.Context, chatID string, did model.ChatRuleThen, on bool) error {
	var p ChatPatch
	if did.Archive {
		p.Archived = &on
	}
	if did.LowPriority {
		p.LowPriority = &on
	}
	if did.Mute {
		until := int64(0)
		if on {
			until = -1
		}
		p.MutedUntil = &until
	}
	if sets, args := p.sql(); len(sets) > 0 {
		if _, err := s.w.ExecContext(ctx, `UPDATE chats SET `+strings.Join(sets, ", ")+` WHERE id = ?`, append(args, chatID)...); err != nil {
			return err
		}
	}
	if did.Label == "" {
		return nil
	}
	q := `DELETE FROM chat_labels WHERE chat_id = ? AND label_id = ?`
	if on {
		q = `INSERT OR IGNORE INTO chat_labels (chat_id, label_id) SELECT ?, id FROM labels WHERE id = ?`
	}
	_, err := s.w.ExecContext(ctx, q, chatID, did.Label)
	return err
}

// ChatRuleLog gives the last changes that rules made, the newest first.
func (s *Store) ChatRuleLog(ctx context.Context) ([]model.ChatRuleLog, error) {
	rows, err := s.r.QueryContext(ctx, `
		SELECT l.n, l.at, l.rule_id, l.rule_name, l.chat_id, l.did, l.undone,
			COALESCE(NULLIF(c.custom_title, ''), NULLIF(c.title, ''), i.name, '')
		FROM chat_rule_log l JOIN chats c ON c.id = l.chat_id
		LEFT JOIN identities i ON c.kind = 'dm' AND i.network = c.network AND i.remote_id = c.other_remote_id
		ORDER BY l.n DESC LIMIT ?`, maxChatRuleLog)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.ChatRuleLog{}
	for rows.Next() {
		var l model.ChatRuleLog
		var did string
		if err = rows.Scan(&l.N, &l.At, &l.RuleID, &l.RuleName, &l.ChatID, &did, &l.Undone, &l.ChatTitle); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(did), &l.Did)
		out = append(out, l)
	}
	return out, rows.Err()
}

// UndoChatRule takes back one line of the log. The rule leaves that chat alone from then on, until
// the rule itself changes.
func (s *Store) UndoChatRule(ctx context.Context, n int64) (*model.Chat, error) {
	var rule, chatID, raw string
	err := s.w.QueryRowContext(ctx, `SELECT rule_id, chat_id, did FROM chat_rule_log WHERE n = ? AND undone = 0`, n).Scan(&rule, &chatID, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var did model.ChatRuleThen
	if err = json.Unmarshal([]byte(raw), &did); err != nil {
		return nil, err
	}
	if err = s.changeByRule(ctx, chatID, did, false); err != nil {
		return nil, err
	}
	if _, err = s.w.ExecContext(ctx, `UPDATE chat_rule_log SET undone = 1 WHERE n = ?`, n); err != nil {
		return nil, err
	}
	if _, err = s.w.ExecContext(ctx, `INSERT OR IGNORE INTO chat_rule_kept (rule_id, chat_id) VALUES (?, ?)`, rule, chatID); err != nil {
		return nil, err
	}
	s.emit("rules.updated", map[string]string{})
	return s.emitChat(ctx, chatID)
}

// TryChatRule says which of the last messages a rule would have hit. It changes nothing.
func (s *Store) TryChatRule(ctx context.Context, r model.ChatRule) (*model.ChatRuleTrial, error) {
	r, err := s.checkChatRule(ctx, r)
	if err != nil {
		return nil, err
	}
	rows, err := s.r.QueryContext(ctx, `
		SELECT m.id, m.chat_id, m.sender_name || char(10) || COALESCE(i.name, ''), m.text, m.attachments <> '[]', c.network, c.kind,
			COALESCE(NULLIF(c.custom_title, ''), NULLIF(c.title, ''), o.name, '')
		FROM messages m JOIN chats c ON c.id = m.chat_id
		LEFT JOIN identities i ON i.network = c.network AND i.remote_id = m.sender_id
		LEFT JOIN identities o ON c.kind = 'dm' AND o.network = c.network AND o.remote_id = c.other_remote_id
		WHERE m.is_me = 0 AND m.deleted = 0 AND m.kind NOT IN ('system', 'notice') AND c.hidden = 0
			AND c.kind <> 'status' AND c.request = 0 AND c.blocked = 0
		ORDER BY m.ts DESC LIMIT ?`, ruleTrialLook)
	if err != nil {
		return nil, err
	}
	out := &model.ChatRuleTrial{Messages: []*model.Message{}}
	var ids []any
	chats := map[string]bool{}
	for rows.Next() {
		var id, chatID, sender, text string
		var files bool
		var c ruleChat
		if err = rows.Scan(&id, &chatID, &sender, &text, &files, &c.network, &c.kind, &c.title); err != nil {
			_ = rows.Close()
			return nil, err
		}
		out.Checked++
		if !ruleMatches(r.When, c, sender, text, files) {
			continue
		}
		chats[chatID] = true
		if out.Hits++; len(ids) < ruleTrialShown {
			ids = append(ids, id)
		}
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	out.Chats = len(chats)
	if len(ids) > 0 {
		out.Messages, err = s.queryMessages(ctx, msgSelect+` WHERE m.id IN (`+placeholders(len(ids))+`) ORDER BY m.ts DESC, m.rowid DESC`, ids...)
	}
	return out, err
}
