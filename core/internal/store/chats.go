package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
)

// ChatIDFromRoom derives the API chat ID from an internal room ID.
func ChatIDFromRoom(roomID string) string {
	local := strings.TrimPrefix(roomID, "!")
	if i := strings.IndexByte(local, ':'); i >= 0 {
		local = local[:i]
	}
	return "c" + local
}

const chatCols = `
SELECT c.id, c.room_id, c.account_id, c.network, c.kind, c.title, c.avatar, c.other_remote_id,
	COALESCE(i.contact_id, ''), COALESCE(i.name, ''), COALESCE(i.avatar, ''),
	c.unread_count, c.mentions, c.last_activity_at, c.archived, c.pinned, c.low_priority,
	COALESCE(c.muted_until, 0), COALESCE(c.snoozed_until, 0), c.done_at,
	c.caps, c.custom_title, c.mentions_only, c.request, c.blocked, c.disappearing, c.read_only, c.agents, c.community,
	c.community_id, COALESCE(co.avatar, ''), c.topic,
	(SELECT COALESCE(group_concat(label_id), '') FROM chat_labels WHERE chat_id = c.id),
	COALESCE(NULLIF(li.name, ''), lm.sender_name), lm.is_me, lm.text, lm.ts, lm.kind, lm.attachments, lm.deleted, lm.status,
	COALESCE(NULLIF(ri.name, ''), lr.sender_name), lr.is_me, lr.key, lr.ts, rm.text, rm.attachments`

const chatJoins = `
LEFT JOIN identities i ON i.network = c.network AND i.remote_id = c.other_remote_id AND c.kind = 'dm'
LEFT JOIN chats co ON co.id = c.community_id AND c.community_id <> ''
LEFT JOIN messages lm ON lm.rowid = (
	SELECT rowid FROM messages WHERE chat_id = c.id AND kind <> 'system' ORDER BY ts DESC, rowid DESC LIMIT 1
)
LEFT JOIN identities li ON li.network = c.network AND li.remote_id = lm.sender_id
LEFT JOIN reactions lr ON lr.rowid = (
	SELECT rowid FROM reactions WHERE chat_id = c.id ORDER BY ts DESC, rowid DESC LIMIT 1
) AND lr.ts >= lm.ts
LEFT JOIN messages rm ON rm.id = lr.message_id
LEFT JOIN identities ri ON ri.network = c.network AND ri.remote_id = lr.sender_id`

const chatSelect = chatCols + ` FROM chats c ` + chatJoins

func scanChat(sc interface{ Scan(...any) error }) (*model.Chat, error) {
	var c model.Chat
	var avatar, contactName, contactAvatar string
	var archived, pinned, low, mentionsOnly, request, blocked, readOnly, agents int
	var caps, labels, communityID, communityAvatar string
	var lmSender, lmText, lmKind, lmAtt, lmStatus sql.NullString
	var lmMe, lmDeleted sql.NullInt64
	var lmTS sql.NullInt64
	var lrSender, lrKey, rmText, rmAtt sql.NullString
	var lrMe, lrTS sql.NullInt64
	err := sc.Scan(&c.ID, &c.RoomID, &c.AccountID, &c.Network, &c.Kind, &c.Title, &avatar, &c.OtherRemoteID,
		&c.ContactID, &contactName, &contactAvatar,
		&c.UnreadCount, &c.Mentions, &c.LastActivityAt, &archived, &pinned, &low,
		&c.MutedUntil, &c.SnoozedUntil, &c.DoneAt,
		&caps, &c.CustomTitle, &mentionsOnly, &request, &blocked, &c.Disappearing, &readOnly, &agents, &c.Community,
		&communityID, &communityAvatar, &c.Topic, &labels,
		&lmSender, &lmMe, &lmText, &lmTS, &lmKind, &lmAtt, &lmDeleted, &lmStatus,
		&lrSender, &lrMe, &lrKey, &lrTS, &rmText, &rmAtt)
	if err != nil {
		return nil, err
	}
	c.Archived, c.Pinned, c.LowPriority = archived == 1, pinned == 1, low == 1
	c.MentionsOnly, c.Request, c.Blocked = mentionsOnly == 1, request == 1, blocked == 1
	c.ReadOnly, c.Agents = readOnly == 1, agents == 1
	c.Labels = []string{}
	if labels != "" {
		c.Labels = strings.Split(labels, ",")
	}
	if c.Kind == "dm" {
		if contactName != "" && (c.Title == "" || c.Title == c.OtherRemoteID) {
			c.Title = contactName
		}
		if avatar == "" {
			avatar = contactAvatar
		}
	}
	if communityID != "" && c.Community != "" {
		c.InCommunity = &model.Community{ID: communityID, Name: c.Community, AvatarURL: model.MediaURL(communityAvatar)}
	}
	if c.Community == c.Title {
		c.Community = ""
	}
	if c.CustomTitle != "" {
		if c.NetworkTitle = c.Title; c.Title == c.CustomTitle {
			c.NetworkTitle = ""
		}
		c.Title = c.CustomTitle
	}
	if c.Title == "" {
		c.Title = "Unnamed chat"
	}
	c.AvatarURL = model.MediaURL(avatar)
	if caps == "" || json.Unmarshal([]byte(caps), &c.Capabilities) != nil {
		c.Capabilities = networks.Caps(c.Network, c.Kind)
	}
	if lmTS.Valid {
		text, agent := previewText(lmText.String, lmAtt.String)
		if lmDeleted.Int64 == 1 {
			text, agent = "Message deleted", false
		}
		c.LastMessage = &model.MessagePreview{SenderName: lmSender.String, IsMe: lmMe.Int64 == 1, Text: text, Timestamp: lmTS.Int64, Agent: agent}
		if c.LastMessage.IsMe && lmDeleted.Int64 != 1 {
			c.LastMessage.Status = lmStatus.String
		}
	}
	if lrTS.Valid {
		text, _ := previewText(rmText.String, rmAtt.String)
		c.LastReaction = &model.ReactionPreview{
			SenderName: lrSender.String, IsMe: lrMe.Int64 == 1, Key: lrKey.String,
			Text: truncate(text, 200), Timestamp: lrTS.Int64,
		}
	}
	return &c, nil
}

// previewText is what the list of chats shows of a message, and whether an AI agent wrote it as
// itself.
func previewText(raw, attachments string) (string, bool) {
	text, agent := model.CutAgentMark(raw)
	if text == "" && attachments != "" && attachments != "[]" {
		text = attachmentLabel(attachments)
	}
	return text, agent
}

func attachmentLabel(raw string) string {
	switch {
	case strings.Contains(raw, `"kind":"image"`):
		return "Photo"
	case strings.Contains(raw, `"kind":"video"`):
		return "Video"
	case strings.Contains(raw, `"kind":"audio"`):
		return "Voice message"
	case strings.Contains(raw, `"kind":"sticker"`):
		return "Sticker"
	default:
		return "Attachment"
	}
}

func (s *Store) GetChat(ctx context.Context, id string) (*model.Chat, error) {
	c, err := scanChat(s.r.QueryRowContext(ctx, chatSelect+` WHERE c.id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return c, err
}

// getChatW reads through the write connection, so it sees our own writes
// immediately (WAL readers may lag a commit behind in the same instant).
func (s *Store) getChatW(ctx context.Context, id string) (*model.Chat, error) {
	c, err := scanChat(s.w.QueryRowContext(ctx, chatSelect+` WHERE c.id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return c, err
}

// ContactChats lists the chats with one person, on every network and account.
func (s *Store) ContactChats(ctx context.Context, contactID string) ([]*model.Chat, error) {
	return s.queryChats(ctx, s.r, chatSelect+` WHERE c.hidden = 0 AND i.contact_id = ?`, contactID)
}

func (s *Store) queryChats(ctx context.Context, db *sql.DB, q string, args ...any) ([]*model.Chat, error) {
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*model.Chat{}
	for rows.Next() {
		c, err := scanChat(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

type ChatFilter struct {
	Filter  string // inbox, unread, later, archived, all
	Network string
	Limit   int
	Cursor  string
}

// ListChats returns visible chats, pinned first, then by activity.
//
// Paging is by keyset: the cursor holds the position of the last chat
// returned, so every page costs the same however far in it is, and a chat
// that moves while the app pages cannot make it skip or repeat another.
// (A plain number is still read as an offset, for a client that has not
// reloaded since the update.) The sort and the page limit run on the chats
// alone, in a subquery; the expensive columns (last message, labels) are
// only fetched for the rows of the page.
func (s *Store) ListChats(ctx context.Context, f ChatFilter) ([]*model.Chat, string, error) {
	if f.Limit <= 0 {
		f.Limit = 200
	}
	f.Limit = min(f.Limit, 1000)
	t := now()
	where := []string{"c.hidden = 0"}
	args := []any{}
	notSnoozed := "(c.snoozed_until IS NULL OR c.snoozed_until <= ?)"
	switch f.Filter {
	case "unread":
		where = append(where, "c.archived = 0", notSnoozed, "c.unread_count > 0")
		args = append(args, t)
	case "later":
		where = append(where, "c.snoozed_until > ?")
		args = append(args, t)
	case "archived":
		where = append(where, "c.archived = 1")
	case "all":
	default:
		where = append(where, "c.archived = 0", notSnoozed)
		args = append(args, t)
	}
	if f.Network != "" {
		where = append(where, "c.network = ?")
		args = append(args, f.Network)
	}
	offset := 0
	if after, ok := parseChatCursor(f.Cursor); ok {
		where = append(where, "(c.pinned, c.last_activity_at, c.id) < (?, ?, ?)")
		args = append(args, b2i(after.pinned), after.at, after.id)
	} else {
		offset, _ = strconv.Atoi(f.Cursor)
	}
	q := chatCols + ` FROM (SELECT * FROM chats c WHERE ` + strings.Join(where, " AND ") +
		` ORDER BY c.pinned DESC, c.last_activity_at DESC, c.id DESC LIMIT ? OFFSET ?) c ` + chatJoins +
		` ORDER BY c.pinned DESC, c.last_activity_at DESC, c.id DESC`
	args = append(args, f.Limit+1, offset)
	chats, err := s.queryChats(ctx, s.r, q, args...)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(chats) > f.Limit {
		chats = chats[:f.Limit]
		last := chats[len(chats)-1]
		next = fmt.Sprintf("k:%d:%d:%s", b2i(last.Pinned), last.LastActivityAt, last.ID)
	}
	return chats, next, nil
}

type chatCursor struct {
	pinned bool
	at     int64
	id     string
}

// parseChatCursor reads "k:<pinned>:<activity>:<id>".
func parseChatCursor(c string) (chatCursor, bool) {
	rest, ok := strings.CutPrefix(c, "k:")
	if !ok {
		return chatCursor{}, false
	}
	parts := strings.SplitN(rest, ":", 3)
	if len(parts) != 3 {
		return chatCursor{}, false
	}
	at, err := strconv.ParseInt(parts[1], 10, 64)
	if err != nil {
		return chatCursor{}, false
	}
	return chatCursor{pinned: parts[0] == "1", at: at, id: parts[2]}, true
}

// EnsureChat creates a hidden placeholder chat for a room if needed.
func (s *Store) EnsureChat(ctx context.Context, roomID string) (string, error) {
	id := ChatIDFromRoom(roomID)
	if _, ok := s.chats.Load(roomID); ok {
		return id, nil
	}
	if _, err := s.w.ExecContext(ctx, `INSERT OR IGNORE INTO chats (id, room_id) VALUES (?, ?)`, id, roomID); err != nil {
		return id, err
	}
	s.chats.Store(roomID, struct{}{})
	return id, nil
}

// ChatMeta is what the bridge knows about a chat.
type ChatMeta struct {
	AccountID     string
	Network       string
	Kind          string // dm, group, channel, space
	Title         string
	Topic         string // the description of a group
	AvatarID      string
	OtherRemoteID string
	Community     string // the name of the community a group is in
	CommunityID   string // the ID of the hidden chat of that community
	// Caps is nil when the account is not connected, which keeps the old value.
	Caps         *model.ChatCapabilities
	Request      bool
	Blocked      bool
	ReadOnly     bool
	Disappearing int64
	// StartLow puts a new chat under low priority. It only counts the first time.
	StartLow bool
}

// ResolveChat fills a placeholder chat with bridge metadata and makes it
// visible (spaces stay hidden, and so does a chat that was removed here).
func (s *Store) ResolveChat(ctx context.Context, roomID string, m ChatMeta) (*model.Chat, error) {
	id, err := s.EnsureChat(ctx, roomID)
	if err != nil {
		return nil, err
	}
	caps := ""
	if m.Caps != nil {
		raw, _ := json.Marshal(m.Caps)
		caps = string(raw)
	}
	hidden := 0
	if m.Kind == "space" || m.AccountID == "" {
		hidden = 1
	}
	res, err := s.w.ExecContext(ctx, resolveChat, id, m.AccountID, m.Network, m.Kind, m.Title, m.AvatarID, m.OtherRemoteID, hidden,
		b2i(m.Request), b2i(m.Blocked), m.Disappearing, b2i(m.ReadOnly), m.Community, m.CommunityID, m.Topic, caps, b2i(m.StartLow))
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return s.getChatW(ctx, id)
	}
	return s.emitChat(ctx, id)
}

// resolveChat only touches a chat when something is different. After a start or a reconnect a network
// names its chats again, nearly all of them as they were, and each used to cost a write and an event
// to every window. What the app shows of the other person of a direct chat comes from the
// identities, see emitChatsWith.
var resolveChat = func() string {
	var set, differs []string
	for _, c := range [][2]string{
		{"account_id", "?2"},
		{"network", "?3"},
		{"kind", "?4"},
		{"title", "COALESCE(NULLIF(?5, ''), title)"},
		{"avatar", "COALESCE(NULLIF(?6, ''), avatar)"},
		{"other_remote_id", "?7"},
		{"hidden", "(CASE WHEN " + isRemoved + " THEN 1 ELSE ?8 END)"},
		{"request", "?9"},
		{"blocked", "?10"},
		{"disappearing", "?11"},
		{"read_only", "?12"},
		{"community", "?13"},
		{"community_id", "?14"},
		{"topic", "?15"},
		{"caps", "COALESCE(NULLIF(?16, ''), caps)"},
		{"low_priority", "(CASE WHEN ?17 AND account_id = '' THEN 1 ELSE low_priority END)"},
	} {
		set = append(set, c[0]+" = "+c[1])
		differs = append(differs, c[0]+" IS NOT "+c[1])
	}
	return `UPDATE chats SET ` + strings.Join(set, ", ") + ` WHERE id = ?1 AND (` + strings.Join(differs, " OR ") + `)`
}()

// emitChanged sends a chat after a write that skips it when it is right already.
func (s *Store) emitChanged(ctx context.Context, res sql.Result, id string) {
	if n, _ := res.RowsAffected(); n > 0 {
		_, _ = s.emitChat(ctx, id)
	}
}

// SetChatProfile updates title and/or avatar (empty values are ignored).
func (s *Store) SetChatProfile(ctx context.Context, roomID, title, avatarID string) error {
	res, err := s.w.ExecContext(ctx, `
		UPDATE chats SET title = COALESCE(NULLIF(?1, ''), title), avatar = COALESCE(NULLIF(?2, ''), avatar)
		WHERE room_id = ?3 AND ((?1 <> '' AND title IS NOT ?1) OR (?2 <> '' AND avatar IS NOT ?2))`, title, avatarID, roomID)
	if err == nil {
		s.emitChanged(ctx, res, ChatIDFromRoom(roomID))
	}
	return err
}

// SetChatTopic changes the description of a group.
func (s *Store) SetChatTopic(ctx context.Context, roomID, topic string) error {
	res, err := s.w.ExecContext(ctx, `UPDATE chats SET topic = ?1 WHERE room_id = ?2 AND topic IS NOT ?1`, topic, roomID)
	if err == nil {
		s.emitChanged(ctx, res, ChatIDFromRoom(roomID))
	}
	return err
}

// ClearChatAvatar removes the photo of a chat.
func (s *Store) ClearChatAvatar(ctx context.Context, roomID string) error {
	res, err := s.w.ExecContext(ctx, `UPDATE chats SET avatar = '' WHERE room_id = ? AND avatar <> ''`, roomID)
	if err == nil {
		s.emitChanged(ctx, res, ChatIDFromRoom(roomID))
	}
	return err
}

// alsoScan reads the columns that a query has after the ones a scan function knows.
type alsoScan struct {
	row  interface{ Scan(...any) error }
	more []any
}

func (a alsoScan) Scan(dest ...any) error { return a.row.Scan(append(dest, a.more...)...) }

// emitSelect is chatSelect with whether the chat was removed here.
const emitSelect = chatCols + `, c.hidden = 1 AND EXISTS (SELECT 1 FROM removed_chats WHERE chat_id = c.id) FROM chats c ` + chatJoins

func (s *Store) emitChat(ctx context.Context, id string) (*model.Chat, error) {
	c, removed, err := s.sendChat(ctx, id)
	if err != nil || removed { // for the app a removed chat is gone
		return c, err
	}
	if c.UnreadCount == 0 && s.OnRead != nil {
		s.OnRead(c.ID)
	}
	return c, nil
}

func (s *Store) sendChat(ctx context.Context, id string) (c *model.Chat, removed bool, err error) {
	s.telling.Lock()
	defer s.telling.Unlock()
	c, err = scanChat(alsoScan{s.w.QueryRowContext(context.WithoutCancel(ctx), emitSelect+` WHERE c.id = ?`, id), []any{&removed}})
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	if err != nil {
		return nil, false, err
	}
	if !removed && c.AccountID != "" && s.hub != nil {
		// A burst of messages in one chat updates it over and over: send the latest state.
		s.hub.PublishLatest("chat.updated", c.ID, c)
	}
	return c, removed, nil
}

// emitChatsWith sends the direct chats with a person, whose name and photo the list of chats shows.
func (s *Store) emitChatsWith(ctx context.Context, network, remoteID string) error {
	if remoteID == "" {
		return nil
	}
	ids, err := idsOf(s.w.QueryContext(ctx, `SELECT id FROM chats WHERE other_remote_id = ? AND network = ? AND other_remote_id <> '' AND kind = 'dm' AND hidden = 0`, remoteID, network))
	for _, id := range ids {
		_, _ = s.emitChat(ctx, id)
	}
	return err
}

// idsOf reads all rows of a query for one text column.
func idsOf(rows *sql.Rows, err error) ([]string, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// emitChats sends the state of many chats as one event.
func (s *Store) emitChats(ctx context.Context, ids []string) error {
	s.telling.Lock()
	defer s.telling.Unlock()
	chats, err := s.queryChats(ctx, s.w, chatSelect+` WHERE c.id IN (`+placeholders(len(ids))+`)`, anySlice(ids)...)
	if err != nil {
		return err
	}
	chats = slices.DeleteFunc(chats, func(c *model.Chat) bool { return c.AccountID == "" })
	if len(chats) > 0 && s.hub != nil {
		s.hub.PublishOver("chats.updated", map[string]any{"chats": chats}, "chat.updated", ids...)
	}
	return nil
}

// emitRemoved tells that a chat is gone, also when an update of it was still about to go out.
func (s *Store) emitRemoved(id string) {
	if s.hub == nil {
		return
	}
	s.telling.Lock()
	defer s.telling.Unlock()
	s.hub.PublishOver("chat.removed", map[string]string{"id": id}, "chat.updated", id)
}

// ChatPatch holds user-controlled chat flags. Nil fields are unchanged;
// for the int fields a pointer to 0 clears the value.
type ChatPatch struct {
	Archived     *bool
	Pinned       *bool
	LowPriority  *bool
	MutedUntil   *int64
	SnoozedUntil *int64
	DoneAt       *int64
	CustomTitle  *string
	MentionsOnly *bool
	Agents       *bool
}

// sql turns the patch into the SET clauses of an UPDATE and their arguments.
func (p ChatPatch) sql() (sets []string, args []any) {
	if p.Archived != nil {
		sets = append(sets, "archived = ?")
		args = append(args, b2i(*p.Archived))
		if *p.Archived {
			sets = append(sets, "snoozed_until = NULL")
		}
	}
	if p.Pinned != nil {
		sets = append(sets, "pinned = ?")
		args = append(args, b2i(*p.Pinned))
	}
	if p.LowPriority != nil {
		sets = append(sets, "low_priority = ?")
		args = append(args, b2i(*p.LowPriority))
	}
	if p.MutedUntil != nil {
		sets = append(sets, "muted_until = ?")
		args = append(args, nullInt(*p.MutedUntil))
	}
	if p.SnoozedUntil != nil {
		sets = append(sets, "snoozed_until = ?")
		args = append(args, nullInt(*p.SnoozedUntil))
		if *p.SnoozedUntil != 0 {
			sets = append(sets, "archived = 0")
		}
	}
	if p.DoneAt != nil {
		sets = append(sets, "done_at = ?")
		args = append(args, *p.DoneAt)
	}
	if p.CustomTitle != nil {
		sets = append(sets, "custom_title = ?")
		args = append(args, *p.CustomTitle)
	}
	if p.Agents != nil {
		sets = append(sets, "agents = ?")
		args = append(args, b2i(*p.Agents))
	}
	if p.MentionsOnly != nil {
		sets = append(sets, "mentions_only = ?")
		args = append(args, b2i(*p.MentionsOnly))
	}
	return sets, args
}

func (s *Store) PatchChat(ctx context.Context, id string, p ChatPatch) (*model.Chat, error) {
	sets, args := p.sql()
	if len(sets) > 0 {
		args = append(args, id)
		res, err := s.w.ExecContext(ctx, `UPDATE chats SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, ErrNotFound
		}
	}
	return s.emitChat(ctx, id)
}

// ChatPatchResult says what happened to one chat of a batch patch.
type ChatPatchResult struct {
	ID    string `json:"id"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

// patchBatchMax is the most chats one batch patch accepts.
const patchBatchMax = 5000

// PatchChats applies one patch to many chats in a single transaction and says per chat whether it
// worked. The new state goes out as chats.updated events of up to 500 chats, not one event per
// chat.
func (s *Store) PatchChats(ctx context.Context, ids []string, p ChatPatch) ([]ChatPatchResult, error) {
	if len(ids) > patchBatchMax {
		return nil, fmt.Errorf("at most %d chats at once", patchBatchMax)
	}
	sets, args := p.sql()
	results := make([]ChatPatchResult, len(ids))
	var changed []string
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var upd *sql.Stmt
	if len(sets) > 0 {
		if upd, err = tx.PrepareContext(ctx, `UPDATE chats SET `+strings.Join(sets, ", ")+` WHERE id = ?`); err != nil {
			return nil, err
		}
		defer func() { _ = upd.Close() }()
	}
	for i, id := range ids {
		results[i] = ChatPatchResult{ID: id, OK: true}
		if upd == nil {
			continue
		}
		res, err := upd.ExecContext(ctx, append(append([]any(nil), args...), id)...)
		if err != nil {
			results[i] = ChatPatchResult{ID: id, Error: "failed"}
			continue
		}
		if n, _ := res.RowsAffected(); n == 0 {
			results[i] = ChatPatchResult{ID: id, Error: "not_found"}
			continue
		}
		changed = append(changed, id)
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	for part := range slices.Chunk(changed, 500) {
		if err = s.emitChats(ctx, part); err != nil {
			return results, err
		}
	}
	return results, nil
}

// MarkChatRead clears the unread counter.
func (s *Store) MarkChatRead(ctx context.Context, id string) (*model.Chat, error) {
	if _, err := s.w.ExecContext(ctx, `UPDATE chats SET unread_count = 0, mentions = 0 WHERE id = ?`, id); err != nil {
		return nil, err
	}
	return s.emitChat(ctx, id)
}

// MarkChatUnread flags a chat as unread (at least one unread message).
func (s *Store) MarkChatUnread(ctx context.Context, id string) (*model.Chat, error) {
	if _, err := s.w.ExecContext(ctx, `UPDATE chats SET unread_count = MAX(unread_count, 1) WHERE id = ?`, id); err != nil {
		return nil, err
	}
	return s.emitChat(ctx, id)
}

// ExpireSnoozes un-snoozes chats whose time has come, so they pop back
// into the inbox, and reports how many changed.
func (s *Store) ExpireSnoozes(ctx context.Context) (int, error) {
	ids, err := idsOf(s.w.QueryContext(ctx, `SELECT id FROM chats WHERE snoozed_until IS NOT NULL AND snoozed_until <= ?`, now()))
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		if _, err = s.w.ExecContext(ctx, `UPDATE chats SET snoozed_until = NULL, unread_count = MAX(unread_count, 1) WHERE id = ?`, id); err != nil {
			return 0, err
		}
		_, _ = s.emitChat(ctx, id)
	}
	return len(ids), nil
}

// ChatAccountID is the account a chat belongs to, without loading the chat.
func (s *Store) ChatAccountID(ctx context.Context, id string) (string, error) {
	var acc string
	err := s.r.QueryRowContext(ctx, `SELECT account_id FROM chats WHERE id = ?`, id).Scan(&acc)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return acc, err
}

// IsMuted reports whether a chat is muted right now.
func IsMuted(c *model.Chat) bool {
	return c.MutedUntil == -1 || c.MutedUntil > now()
}

// DeleteChatByRoom removes a chat and its messages.
func (s *Store) DeleteChatByRoom(ctx context.Context, roomID string) error {
	id := ChatIDFromRoom(roomID)
	tx, err := s.w.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	files, err := filesOf(ctx, tx, `m.chat_id = ?`, id)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM chats WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	s.chats.Delete(roomID)
	if n, _ := res.RowsAffected(); n > 0 {
		s.dropped(files)
		s.emitRemoved(id)
	}
	return nil
}

// LastMessageID returns the newest message in a chat.
func (s *Store) LastMessageID(ctx context.Context, chatID string) (string, int64, error) {
	var id string
	var ts int64
	err := s.r.QueryRowContext(ctx, `SELECT id, ts FROM messages WHERE chat_id = ? ORDER BY ts DESC, rowid DESC LIMIT 1`, chatID).Scan(&id, &ts)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrNotFound
	}
	return id, ts, err
}

// MessageTS returns the timestamp and chat of a message.
func (s *Store) MessageTS(ctx context.Context, id string) (string, int64, error) {
	var chat string
	var ts int64
	err := s.w.QueryRowContext(ctx, `SELECT chat_id, ts FROM messages WHERE id = ?`, id).Scan(&chat, &ts)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrNotFound
	}
	return chat, ts, err
}

// Emit publishes an event that is not tied to a row (typing, login).
func (s *Store) Emit(typ string, data any) { s.emit(typ, data) }

// CountAgentChats counts the chats where the user let agents write as an agent, one by one.
func (s *Store) CountAgentChats(ctx context.Context) (n int, err error) {
	err = s.r.QueryRowContext(ctx, "SELECT COUNT(*) FROM chats WHERE agents = 1 AND hidden = 0").Scan(&n)
	return n, err
}
