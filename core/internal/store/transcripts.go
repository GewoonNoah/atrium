package store

import (
	"context"
	"database/sql"

	"github.com/IAMichan/atrium/core/internal/model"
)

// textMatches finds the messages whose own text matches, voiceMatches those with a voice message
// in which it is said.
const (
	textMatches  = `SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?`
	voiceMatches = `SELECT m.rowid FROM transcripts_fts f JOIN transcripts t ON t.id = f.rowid
		JOIN messages m ON m.id = t.message_id WHERE transcripts_fts MATCH ?`
)

// SetTranscript keeps what is said in a recording of a message. An empty text means that nobody
// says anything in it.
func (s *Store) SetTranscript(ctx context.Context, messageID, mediaID, text string) (*model.Message, error) {
	res, err := s.w.ExecContext(ctx, `
		INSERT INTO transcripts (message_id, media_id, text)
		SELECT id, ?2, ?3 FROM messages WHERE id = ?1 AND deleted = 0
			AND EXISTS (SELECT 1 FROM json_each(messages.attachments)
				WHERE json_extract(value, '$.id') = ?2 AND json_extract(value, '$.kind') = 'audio')
		ON CONFLICT (message_id, media_id) DO UPDATE SET text = excluded.text`, messageID, mediaID, text)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return s.emitMessage(ctx, messageID)
}

// loadTranscripts fills in the text of the recordings in these messages.
func (s *Store) loadTranscripts(ctx context.Context, db *sql.DB, msgs []*model.Message) error {
	audio := map[string]*model.Message{}
	var ids []string
	for _, m := range msgs {
		for _, a := range m.Attachments {
			if a.Kind == "audio" && audio[m.ID] == nil {
				audio[m.ID] = m
				ids = append(ids, m.ID)
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	rows, err := db.QueryContext(ctx, `SELECT message_id, media_id, text FROM transcripts
		WHERE message_id IN (`+placeholders(len(ids))+`)`, anySlice(ids)...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var messageID, mediaID, text string
		if err = rows.Scan(&messageID, &mediaID, &text); err != nil {
			return err
		}
		atts := audio[messageID].Attachments
		for i := range atts {
			if atts[i].ID == mediaID {
				atts[i].Transcript = &text
			}
		}
	}
	return rows.Err()
}
