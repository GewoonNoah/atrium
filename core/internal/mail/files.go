package mail

import (
	"context"
	"path"
	"slices"
	"strings"
)

// FoundFile is a file with the message it is in.
type FoundFile struct {
	MessageID string  `json:"message_id"`
	MailboxID string  `json:"mailbox_id"`
	Part      string  `json:"part"`
	Name      string  `json:"name"`
	Type      string  `json:"type"`
	Kind      string  `json:"kind"`
	Size      int64   `json:"size"`
	Subject   string  `json:"subject"`
	From      Address `json:"from"`
	Date      int64   `json:"date"`
}

// The kinds of file to filter on. People know those; a MIME type often says nothing.
const (
	FilePDF    = "pdf"
	FileImage  = "image"
	FileText   = "document"
	FileSheet  = "spreadsheet"
	FileSlides = "presentation"
	FileZip    = "archive"
	FileAudio  = "audio"
	FileVideo  = "video"
	FileEvent  = "calendar"
	FileOther  = "other"
)

var fileKinds = map[string][]string{
	FilePDF: {"pdf"}, FileImage: {"png", "jpg", "jpeg", "gif", "webp", "heic", "bmp", "tif", "tiff", "svg", "avif"},
	FileText: {"doc", "docx", "odt", "rtf", "txt", "md", "pages", "epub"}, FileSheet: {"xls", "xlsx", "xlsm", "ods", "csv", "numbers"},
	FileSlides: {"ppt", "pptx", "odp", "key"}, FileZip: {"zip", "rar", "7z", "gz", "tar", "tgz", "bz2", "xz"},
	FileAudio: {"mp3", "wav", "m4a", "ogg", "opus", "flac", "aac"}, FileVideo: {"mp4", "mov", "avi", "mkv", "webm"}, FileEvent: {"ics", "vcs"},
}

func kindOf(name, mime string) string {
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))
	for kind, list := range fileKinds {
		if slices.Contains(list, ext) {
			return kind
		}
	}
	major, minor, _ := strings.Cut(mime, "/")
	switch {
	case minor == "pdf":
		return FilePDF
	case major == "image", major == "audio", major == "video":
		return major
	case minor == "calendar":
		return FileEvent
	}
	return FileOther
}

func foundFile(m *Message, a Attachment) FoundFile {
	return FoundFile{m.ID, m.MailboxID, a.Part, a.Name, a.Type, kindOf(a.Name, a.Type), a.Size, m.Subject, m.From, m.Date}
}

// FileQuery is what to look for. Everything that is filled in has to match.
type FileQuery struct {
	Text      string // in the name of the file, or in the subject
	Kind      string
	From      string // in the name or the address of the sender
	MailboxID string
	After     int64
	Until     int64
	Before    int64 // for the next page: the date and the id of the last message
	BeforeID  string
	Limit     int
}

// FilePage is a list of files, the newest first. A message is never split over two pages.
type FilePage struct {
	Files []FoundFile `json:"files"`
	More  bool        `json:"more"`
}

// Files searches the files of all mail on this computer.
func (s *Service) Files(ctx context.Context, q FileQuery) (*FilePage, error) {
	if q.Kind != "" && q.Kind != FileOther && fileKinds[q.Kind] == nil {
		return nil, invalid("The kind of file is pdf, image, document, spreadsheet, presentation, archive, audio, video, calendar or other")
	}
	if q.Limit <= 0 {
		q.Limit = 50
	}
	q.Limit = min(q.Limit, 200)
	where := []string{`x.has_files = 1`, `x.folder_id NOT IN (SELECT id FROM folders WHERE role IN ('junk', 'trash', 'drafts'))`}
	var args []any
	add := func(clause string, values ...any) { where, args = append(where, clause), append(args, values...) }
	if q.MailboxID != "" {
		add(`x.mailbox_id = ?`, q.MailboxID)
	}
	if q.From != "" {
		add(`instr(lower(x.from_name || ' ' || x.from_email), lower(?)) > 0`, strings.TrimSpace(q.From))
	}
	if q.After > 0 {
		add(`x.date >= ?`, q.After)
	}
	if q.Until > 0 {
		add(`x.date < ?`, q.Until)
	}
	if q.Before > 0 {
		add(`(x.sort, x.id) < (COALESCE((SELECT sort FROM messages WHERE id = ?), ?), ?)`, q.BeforeID, q.Before, q.BeforeID)
	}
	rows, err := s.db.r.QueryContext(ctx, `SELECT `+messageCols+` FROM messages x WHERE `+strings.Join(where, " AND ")+withinSQL(ctx, `x.mailbox_id`)+` ORDER BY x.sort DESC, x.id DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	words := strings.Fields(strings.ToLower(q.Text))
	out := &FilePage{Files: []FoundFile{}}
	seen := map[string]bool{}
	for rows.Next() {
		m, err := scanMessage(rows)
		if err != nil {
			return nil, err
		}
		for _, a := range m.Attachments {
			f := foundFile(&m, a)
			text := strings.ToLower(f.Name + " " + f.Subject)
			if a.Inline || q.Kind != "" && f.Kind != q.Kind || slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(text, w) }) {
				continue
			}
			key := m.MailboxID + "\x00" + m.key() + "\x00" + a.Part
			if seen[key] {
				continue
			}
			seen[key] = true
			if len(out.Files) >= q.Limit && out.Files[len(out.Files)-1].MessageID != m.ID {
				out.More = true
				return out, nil
			}
			out.Files = append(out.Files, f)
		}
	}
	return out, rows.Err()
}
