package api

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/IAMichan/atrium/core/internal/fitframe"
	"github.com/IAMichan/atrium/core/internal/mail"
)

// maxMailBody has room for 25 MB of files in base64.
const maxMailBody = 40 << 20

// mailMediaPath are the mail routes that a frame or a picture loads, with the media token.
// The path is still escaped here: the id of a mail in a web mailbox can have a slash in it.
var mailMediaPath = regexp.MustCompile(`^/v1/mail/(messages/([A-Za-z0-9-]+|web(:|%3[Aa])[A-Za-z0-9%:+=~_.-]+)/(frame|files/[0-9.]+)|mailboxes/[A-Za-z0-9-]+/signature/frame)$`)

// mailError turns the errors of the mail part into answers.
func mailError(err error) error {
	var wrong *mail.Invalid
	switch {
	case mail.MaybeSent(err):
		return &apiError{http.StatusConflict, "maybe_sent", sentence(firstLine(err))}
	case errors.As(err, &wrong):
		return badRequest(sentence(wrong.Message))
	case errors.Is(err, mail.ErrNotFound):
		return &apiError{http.StatusNotFound, "not_found", "That is not there (any more)"}
	case errors.Is(err, mail.ErrDuplicate), errors.Is(err, mail.ErrWeb):
		return &apiError{http.StatusConflict, "conflict", sentence(firstLine(err))}
	case errors.Is(err, mail.ErrNotRead):
		return &apiError{http.StatusConflict, "not_opened", sentence(firstLine(err))}
	case errors.Is(err, mail.ErrOffline), errors.Is(err, mail.ErrNoApp), errors.Is(err, mail.ErrNotTaken):
		return &apiError{http.StatusServiceUnavailable, "offline", sentence(firstLine(err))}
	case errors.Is(err, mail.ErrPassword):
		return &apiError{http.StatusUnprocessableEntity, "needs_password", sentence(firstLine(err))}
	}
	return err
}

func firstLine(err error) string { line, _, _ := strings.Cut(err.Error(), "\n"); return line }

func (s *Server) mailRoutes(mux *http.ServeMux, route func(string, handlerFunc)) {
	if s.Mail == nil {
		return
	}
	route("GET /v1/mail/mailboxes", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.Mailboxes(r.Context()) })
	route("POST /v1/mail/mailboxes", s.addMailbox)
	route("PATCH /v1/mail/mailboxes/{id}", s.patchMailbox)
	route("DELETE /v1/mail/mailboxes/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Mail.Remove(r.Context(), r.PathValue("id"))
	})
	route("POST /v1/mail/mailboxes/{id}/reconnect", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Reconnect(r.Context(), r.PathValue("id"))
	})
	route("PUT /v1/mail/mailboxes/{id}/unread", s.webUnread)
	route("PUT /v1/mail/mailboxes/{id}/recent", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in mail.WebPage
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return nil, s.Mail.PutWeb(r.Context(), r.PathValue("id"), in)
	})
	route("PUT /v1/mail/mailboxes/{id}/photos", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Photos []mail.PagePhoto `json:"photos"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return nil, s.Mail.PutPhotos(r.Context(), r.PathValue("id"), in.Photos)
	})
	route("DELETE /v1/mail/mailboxes/{id}/recent", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Mail.ForgetWeb(r.Context(), r.PathValue("id"))
	})
	route("GET /v1/mail/mailboxes/{id}/folders", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		id := r.PathValue("id")
		if box, err := s.Mail.Mailbox(r.Context(), id); err != nil || box.Kind != mail.KindWeb || box.Provider == mail.ProviderGmailWeb {
			return s.Mail.Folders(r.Context(), id)
		}
		// The names have the whole path here, like those of other mailboxes.
		list, err := s.Mail.WebFolders(r.Context(), id, false)
		for i := range list {
			first, rest, inside := strings.Cut(list[i].ID, " > ")
			list[i].Role = cmp.Or(list[i].Role, mail.WebFolderRole(list[i].ID))
			if mail.WebFolderRole(first) == mail.RoleInbox {
				first = "Inbox" // in any language, as the app knows it
			}
			if list[i].Name = first; inside {
				list[i].Name += " / " + strings.ReplaceAll(rest, " > ", " / ")
			}
		}
		return list, err
	})
	route("POST /v1/mail/mailboxes/{id}/folders", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Name     string `json:"name"`
			ParentID string `json:"parent_id"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.NewFolder(r.Context(), r.PathValue("id"), in.ParentID, in.Name)
	})
	route("POST /v1/mail/logos", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Domains []string `json:"domains"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.SenderLogos(r.Context(), in.Domains)
	})
	route("POST /v1/mail/photos", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Emails []string `json:"emails"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		photos, err := s.Mail.SenderPhotos(r.Context(), in.Emails)
		return map[string][]mail.SenderPhoto{"photos": photos}, err
	})
	route("POST /v1/mail/unread", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			IDs []string `json:"ids"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		ids, err := s.Mail.Unread(r.Context(), in.IDs[:min(len(in.IDs), mail.MaxUnread)])
		return map[string][]string{"ids": ids}, err
	})
	route("GET /v1/mail/guess", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.Guess(r.Context(), r.URL.Query().Get("email"))
	})
	route("GET /v1/mail/microsoft", func(_ http.ResponseWriter, r *http.Request) (any, error) { return s.Mail.MicrosoftApp(r.Context()) })
	route("PUT /v1/mail/microsoft", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			ClientID string `json:"client_id"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.SetMicrosoftApp(r.Context(), in.ClientID)
	})
	route("POST /v1/mail/microsoft/sign-ins", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in mail.SignInAsk
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		return s.Mail.StartSignIn(r.Context(), in)
	})
	route("GET /v1/mail/microsoft/sign-ins/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.Mail.SignInState(r.PathValue("id"))
	})
	route("DELETE /v1/mail/microsoft/sign-ins/{id}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		s.Mail.CancelSignIn(r.PathValue("id"))
		return nil, nil
	})
	route("GET /v1/mail/messages", s.listMail)
	route("POST /v1/mail/refresh", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		q := mailQuery(r)
		if s.isWebBox(r.Context(), q.MailboxID) {
			return nil, s.Mail.RefreshWeb(r.Context(), q.MailboxID, q.FolderID, r.URL.Query().Get("check") == "1")
		}
		if q.MailboxID != "" || q.FolderID != "" {
			return nil, s.Mail.Refresh(r.Context(), q)
		}
		// The same folder in every mailbox.
		web := make(chan error, 1)
		go func() { web <- s.Mail.RefreshWebRole(r.Context(), q.Role) }()
		return nil, errors.Join(s.Mail.Refresh(r.Context(), q), <-web)
	})
	route("POST /v1/mail/older", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		q := mailQuery(r)
		if s.isWebBox(r.Context(), q.MailboxID) {
			return map[string]int{"added": 0}, nil // all that can be had is in the list already
		}
		n, err := s.Mail.Older(r.Context(), q)
		return map[string]int{"added": n}, err
	})
	route("POST /v1/mail/search", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		missed, err := s.searchEverywhere(r.Context(), mailQuery(r))
		if err != nil {
			return nil, err
		}
		page, err := s.Mail.List(r.Context(), mailQuery(r))
		if err != nil {
			return nil, err
		}
		return struct {
			*mail.Page
			NotSearched []mail.Unsearched `json:"not_searched,omitempty"`
		}{page, missed}, nil
	})
	route("GET /v1/mail/index", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return s.mailIndex(r.Context())
	})
	route("PUT /v1/mail/index", func(w http.ResponseWriter, r *http.Request) (any, error) {
		var in struct {
			Enabled bool `json:"enabled"`
		}
		if err := decode(w, r, &in); err != nil {
			return nil, err
		}
		if err := s.Mail.SetIndexing(r.Context(), in.Enabled); err != nil {
			return nil, err
		}
		return s.mailIndex(r.Context())
	})
	route("GET /v1/mail/messages/{id}", s.getMail)
	route("GET /v1/mail/messages/{id}/edit", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		page, err := s.Mail.EditHTML(r.Context(), r.PathValue("id"))
		return map[string]string{"html": page}, err
	})
	route("POST /v1/mail/messages/{id}/pictures", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		m, err := s.Mail.Pictures(r.Context(), r.PathValue("id"))
		return s.withRemote(r.Context(), m, err)
	})
	mux.HandleFunc("GET /v1/mail/messages/{id}/frame", s.mailFrame)
	mux.HandleFunc("GET /v1/mail/mailboxes/{id}/signature/frame", s.signatureFrame)
	mux.HandleFunc("GET /v1/mail/messages/{id}/files/{part}", s.mailFile)
	route("POST /v1/mail/mark", s.markMail)
	route("POST /v1/mail/move", s.moveMail)
	route("POST /v1/mail/send", func(w http.ResponseWriter, r *http.Request) (any, error) {
		out, all, err := decodeMail(w, r)
		if err != nil {
			return nil, err
		}
		if web, err := s.writeWeb(r.Context(), out, all, mail.JobSend); web || err != nil {
			return nil, err
		}
		return nil, s.Mail.Send(r.Context(), out)
	})
	route("POST /v1/mail/drafts", func(w http.ResponseWriter, r *http.Request) (any, error) {
		out, all, err := decodeMail(w, r)
		if err != nil {
			return nil, err
		}
		if web, err := s.writeWeb(r.Context(), out, all, mail.JobDraft); web || err != nil {
			return nil, err
		}
		_, err = s.Mail.SaveDraft(r.Context(), out)
		return nil, err
	})
	route("POST /v1/mail/jobs/{id}", s.finishMailJob)
	route("POST /v1/mail/jobs/{id}/take", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		return nil, s.Mail.Jobs().Take(r.PathValue("id"))
	})
	route("POST /v1/mail/mailboxes/{id}/warm", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		if id := r.PathValue("id"); s.isWebBox(r.Context(), id) {
			s.Mail.Jobs().Warm(id)
		}
		return nil, nil
	})
	route("GET /v1/mail/jobs/{id}/files/{n}", func(_ http.ResponseWriter, r *http.Request) (any, error) {
		n, err := strconv.Atoi(r.PathValue("n"))
		if err != nil {
			return nil, mail.ErrNotFound
		}
		return s.Mail.Jobs().File(r.PathValue("id"), n)
	})
	s.mailExtraRoutes(route)
}

func (s *Server) mailIndex(ctx context.Context) (any, error) {
	on, err := s.Mail.Indexing(ctx)
	if err != nil {
		return nil, err
	}
	list, err := s.Mail.Index(ctx)
	return map[string]any{"enabled": on, "mailboxes": list}, err
}

func (s *Server) addMailbox(w http.ResponseWriter, r *http.Request) (any, error) {
	var in mail.New
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.Mail.Add(r.Context(), in)
}

func (s *Server) patchMailbox(w http.ResponseWriter, r *http.Request) (any, error) {
	var in mail.Patch
	// More than other bodies: there can be a logo in it.
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&in); err != nil {
		return nil, badRequest("Invalid JSON body")
	}
	if in.Password != nil && isRemote(r) {
		return nil, &apiError{http.StatusForbidden, "only_on_computer", "You can only change the password in the Atrium app on your computer"}
	}
	return s.Mail.Update(r.Context(), r.PathValue("id"), in)
}

func (s *Server) webUnread(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Unread int `json:"unread"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	return s.Mail.SetWebUnread(r.Context(), r.PathValue("id"), in.Unread)
}

func mailQuery(r *http.Request) mail.Query {
	q := r.URL.Query()
	before, _ := strconv.ParseInt(q.Get("before"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	return mail.Query{
		MailboxID: q.Get("mailbox"), FolderID: q.Get("folder"), Role: q.Get("role"), Text: q.Get("q"),
		Unread: q.Get("unread") == "1", Starred: q.Get("starred") == "1", Files: q.Get("files") == "1",
		Before: before, BeforeID: q.Get("before_id"), Limit: limit,
	}
}

func (s *Server) listMail(_ http.ResponseWriter, r *http.Request) (any, error) {
	return s.Mail.List(r.Context(), mailQuery(r))
}

func (s *Server) getMail(_ http.ResponseWriter, r *http.Request) (any, error) {
	id, peek := r.PathValue("id"), r.URL.Query().Get("peek") == "1"
	if _, _, web := mail.SplitWebID(id); web && peek && !s.Mail.WebKept(r.Context(), id) {
		return nil, mail.ErrNotRead // a page only works for what somebody opens
	}
	m, err := s.Mail.Get(r.Context(), id)
	if err != nil {
		return nil, err
	}
	// The app loads the next mail ahead; that is not reading it.
	if !peek {
		s.Mail.Opened(r.Context(), m.ID)
	}
	return s.withRemote(r.Context(), m, nil)
}

// withRemote also says whether a message has pictures from the internet, and whether it is junk: the
// app does not load them there by itself.
func (s *Server) withRemote(ctx context.Context, m *mail.Message, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return struct {
		*mail.Message
		RemoteImages bool `json:"remote_images"`
		Junk         bool `json:"junk,omitempty"`
	}{m, m.HasRemote(), s.Mail.InJunk(ctx, m)}, nil
}

func (s *Server) markMail(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs     []string `json:"ids"`
		Unread  *bool    `json:"unread"`
		Starred *bool    `json:"starred"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	web, own := splitWeb(in.IDs)
	if len(web) > 0 {
		var actions []string
		if in.Unread != nil {
			actions = append(actions, map[bool]string{true: mail.JobUnread, false: mail.JobSeen}[*in.Unread])
		}
		if in.Starred != nil {
			if err := s.onlyOutlook(r.Context(), web); err != nil {
				return nil, err
			}
			actions = append(actions, map[bool]string{true: mail.JobStar, false: mail.JobUnstar}[*in.Starred])
		}
		for _, action := range actions {
			if err := s.changeWeb(r.Context(), web, mail.Job{Action: action}); err != nil {
				return nil, err
			}
		}
		if len(own) == 0 && len(actions) > 0 {
			return nil, nil
		}
	}
	return nil, s.Mail.Mark(r.Context(), own, in.Unread, in.Starred)
}

func (s *Server) moveMail(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		IDs      []string `json:"ids"`
		Role     string   `json:"role"`
		FolderID string   `json:"folder_id"`
	}
	if err := decode(w, r, &in); err != nil {
		return nil, err
	}
	web, own := splitWeb(in.IDs)
	if len(web) > 0 {
		var change mail.Job
		var err error
		if in.FolderID != "" {
			change, err = s.webMove(r.Context(), web, in.FolderID)
		} else {
			change, err = s.webRole(r.Context(), web, in.Role)
		}
		if err != nil {
			return nil, err
		}
		if err := s.changeWeb(r.Context(), web, change); err != nil || len(own) == 0 {
			return nil, err
		}
	}
	return nil, s.Mail.Move(r.Context(), own, in.Role, in.FolderID)
}

// decodeMail also tells whether an answer goes to everybody. Only the page of a web mailbox needs that.
func decodeMail(w http.ResponseWriter, r *http.Request) (out mail.Outgoing, all bool, err error) {
	var in struct {
		mail.Outgoing
		ReplyAll bool `json:"reply_all"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxMailBody)).Decode(&in); err != nil {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return out, false, badRequest("The files are larger than 25 MB together, which most mail servers refuse")
		}
		return out, false, badRequest("Invalid JSON body")
	}
	return in.Outgoing, in.ReplyAll, nil
}

// maxJobBody has room for a conversation with its HTML, and for a file of 30 MB in base64.
const maxJobBody = 44 << 20

func (s *Server) finishMailJob(w http.ResponseWriter, r *http.Request) (any, error) {
	var in struct {
		Data  json.RawMessage `json:"data"`
		Error string          `json:"error"`
		// MaybeSent: Send was pressed, and the page did not show what came of it.
		MaybeSent bool `json:"maybe_sent"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJobBody)).Decode(&in); err != nil {
		return nil, badRequest("Invalid JSON body")
	}
	return nil, s.Mail.Jobs().Finish(r.PathValue("id"), in.Data, in.Error, in.MaybeSent)
}

// mailFrame is the page of one HTML mail, for a frame in the app. It is written by a stranger, so
// the policy allows nothing: no scripts, no forms, no connections. Pictures from the internet tell
// the sender that and where the mail was opened; they need images=1. With fit=1 the page has one script,
// of Atrium itself, that tells the app how high the mail is; the policy names it, so no other one runs.
func (s *Server) mailFrame(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	own := "http://" + r.Host
	token := url.QueryEscape(r.URL.Query().Get("token"))
	dark := mail.DarkPage(r.URL.Query().Get("dark"))
	body, _, err := s.Mail.HTML(r.Context(), id, dark, func(part string) string {
		return fmt.Sprintf("%s/v1/mail/messages/%s/files/%s?token=%s", own, url.PathEscape(id), part, token)
	})
	if err != nil {
		http.Error(w, "This mail could not be opened", http.StatusNotFound)
		return
	}
	pictures := "data: " + own
	if r.URL.Query().Get("images") == "1" {
		pictures += " https: http:"
	}
	s.writeFrame(w, body, pictures, dark, r.URL.Query().Get("fit") == "1")
}

// frameLayout keeps long words and wide pictures inside the frame. Mail is laid out with tables, and a
// column is as narrow as its content allows: with overflow-wrap:anywhere that is one letter, and with
// only max-width:100% a picture in it can shrink to nothing. SignatureFrame.tsx measures with the same.
const frameLayout = `font:14px/1.5 system-ui,sans-serif;overflow-wrap:break-word}img{max-width:100%}td img,th img{max-width:max(100%,min(150px,25vw))}`

const fitScript = fitframe.Watch + "fit()"

// writeFrame gives HTML that can do nothing, with pictures from the given places only. dark is the color
// of the page in the dark theme, or nothing. fit lets the page tell how high it is.
func (s *Server) writeFrame(w http.ResponseWriter, body, pictures, dark string, fit bool) {
	scheme, page := "light", "background:#fff;color:#1a1a1a"
	if dark != "" {
		scheme, page = "dark", "background:#"+dark+";color:#e8eaee}hr{border-color:#3a3f4b"
	}
	script, sandbox := "", "sandbox allow-popups allow-popups-to-escape-sandbox"
	if fit {
		script, sandbox = "script-src "+fitframe.Source(fitScript)+"; ", sandbox+" allow-scripts"
		body += "<script>" + fitScript + "</script>"
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("Content-Security-Policy", "default-src 'none'; "+script+"img-src "+pictures+"; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'; frame-ancestors "+
		strings.Join(s.AllowedOrigins, " ")+"; "+sandbox)
	_, _ = fmt.Fprint(w, `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="`+scheme+`"><style>html{`+page+`}body{margin:16px 20px;`+frameLayout+`pre{white-space:pre-wrap}</style>`, body)
}

// shown are the kinds of file a browser may show by itself. SVG is not one of them: it can hold scripts.
var shown = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/bmp": true, "image/avif": true}

func (s *Server) mailFile(w http.ResponseWriter, r *http.Request) {
	a, raw, err := s.Mail.File(r.Context(), r.PathValue("id"), r.PathValue("part"))
	if err != nil {
		s.respond(w, r, func(http.ResponseWriter, *http.Request) (any, error) { return nil, err })
		return
	}
	writeMailFile(w, a, raw)
}

func writeMailFile(w http.ResponseWriter, a *mail.Attachment, raw []byte) {
	h := w.Header()
	how, kind := "attachment", "application/octet-stream"
	if shown[a.Type] {
		how, kind = "inline", a.Type
	}
	h.Set("Content-Type", kind)
	h.Set("Content-Disposition", mime.FormatMediaType(how, map[string]string{"filename": a.Name}))
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	h.Set("Cache-Control", "private, max-age=600")
	h.Set("Content-Length", strconv.Itoa(len(raw)))
	_, _ = w.Write(raw)
}

// webJob does something in the page of a web mailbox and gives what the app found there.
func (s *Server) webJob(ctx context.Context, j mail.Job) (map[string]any, error) {
	raw, err := s.Mail.Jobs().Run(ctx, j)
	if err != nil {
		return nil, err
	}
	out := map[string]any{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &out)
	}
	return out, nil
}
