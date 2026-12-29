package agent

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"text/tabwriter"
	"time"
	"unicode"
)

const mailUsage = `Manage the mail in Atrium from a terminal. Atrium has to be open, with AI agents turned on in
Settings, AI and speech. What you may do with mail is set there too.

  atriumd mail boxes                          the mailboxes, with unread counts
  atriumd mail list [mailbox]                 newest mail; --unread --starred --folder sent -n 50 --all
                                              --folder also takes the name of any folder
  atriumd mail search [mailbox] <words>       --folder archive; --server also asks the mail servers
        filters: from:noor to:me subject:offer after:2026-01-31 before:2026-03-01 has:file
  atriumd mail read <id>                      the text of one mail
  atriumd mail file <id> [name]               saves a file of it here; --to <folder> for another place
  atriumd mail send <mailbox> --to a@b.nl --subject "..." [--cc --bcc --reply <id>] [text, or - for stdin]
        --at "tomorrow 9:00" sends it later, --remind 5 warns when nobody answers in 5 days
        --file plan.pdf attaches a file, --forward <id> passes a mail on with its files; both wait for your yes
  atriumd mail draft <mailbox> ...            the same, but keeps it with the drafts
        --reply <id> [text] answers a mail in every mailbox; add --reply-all to answer everybody
        --change <id> [text] puts another version in the place of a draft
  atriumd mail prepare <mailbox> ...          the same, but puts it ready in Atrium for you to look at, change and send
        --change <id> --rev <n> [text] puts another version there; atriumd mail send-now <id> sends it
  atriumd mail archive|trash|junk|inbox|seen|unseen|star|unstar <id>...
  atriumd mail move <folder-id> <id>...
  atriumd mail folders <mailbox>
  atriumd mail add <provider> <email>[=name]... [--session-of <mailbox>]
        providers: microsoft, outlook, outlook-live, gmail, gmail-web, imap (with --imap host:port --smtp host:port)
        a shared mailbox: add microsoft info@example.com --session-of me@example.com
  atriumd mail set <mailbox> [--name N] [--sender "Alex Vos"] [--color #2563eb] [--logo file.png]
        [--position 0] [--group Work] [--notify on|off]
        a new name makes a new group; --group "" takes the mailbox out of its group
        only you see the name, others see the sender; --logo "" takes the logo away
  atriumd mail reconnect|remove <mailbox>
` + mailUsageExtra + `

A mailbox is its id, its name or its address. Add --json anywhere for the full answer.`

// MailCLI runs one command. It uses the same tools as MCP, so both can do exactly the same.
func MailCLI(ctx context.Context, args, dirs []string, in io.Reader, out io.Writer) error {
	c := &mailCLI{in: in, out: out, client: &client{dir: dirs[len(dirs)-1]}}
	for _, d := range dirs {
		if _, err := os.Stat(filepath.Join(d, accessFile)); err == nil {
			c.client = &client{dir: d}
			break
		}
	}
	if i := slices.Index(args, "--json"); i >= 0 {
		c.json = true
		args = slices.Delete(slices.Clone(args), i, i+1)
	}
	if len(args) == 0 || args[0] == "help" || args[0] == "-h" || args[0] == "--help" {
		_, err := fmt.Fprintln(out, mailUsage)
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()
	return c.run(ctx, args[0], args[1:])
}

type mailCLI struct {
	in     io.Reader
	out    io.Writer
	client *client
	json   bool
}

func (c *mailCLI) call(ctx context.Context, name string, in args, into any) error {
	t, _ := findTool(name)
	ctx, cancel := context.WithTimeout(ctx, mailLimit)
	defer cancel()
	got, err := t.run(ctx, c.client, in)
	if err != nil || into == nil {
		return err
	}
	b, err := json.Marshal(got)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, into)
}

func (c *mailCLI) dump(v any) error {
	e := json.NewEncoder(c.out)
	e.SetIndent("", "  ")
	return e.Encode(v)
}

type cliBox struct {
	ID, Name, Email, Kind, State, Error, Group string
	Unread                                     int
}

func (c *mailCLI) boxes(ctx context.Context) ([]cliBox, error) {
	var res struct{ Mailboxes []cliBox }
	err := c.call(ctx, "list_mailboxes", nil, &res)
	return res.Mailboxes, err
}

// box finds a mailbox by id, name or address.
func (c *mailCLI) box(ctx context.Context, what string) (cliBox, error) {
	list, err := c.boxes(ctx)
	if err != nil {
		return cliBox{}, err
	}
	var hits []cliBox
	for _, b := range list {
		if b.ID == what {
			return b, nil
		}
		if strings.EqualFold(b.Name, what) || strings.EqualFold(b.Email, what) {
			hits = append(hits, b)
		}
	}
	switch len(hits) {
	case 0:
		return cliBox{}, fmt.Errorf("there is no mailbox %q; see: atriumd mail boxes", what)
	case 1:
		return hits[0], nil
	}
	return cliBox{}, fmt.Errorf("%q is the name of several mailboxes; use the id from: atriumd mail boxes", what)
}

// parse lets flags stand before, between and after the other words.
func parse(fs *flag.FlagSet, args []string) ([]string, error) {
	fs.SetOutput(io.Discard)
	var words []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		args = fs.Args()
		if len(args) == 0 {
			return words, nil
		}
		words, args = append(words, args[0]), args[1:]
	}
}

type many []string

func (m *many) String() string { return strings.Join(*m, ",") }
func (m *many) Set(v string) error {
	for s := range strings.SplitSeq(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			*m = append(*m, s)
		}
	}
	return nil
}

var changes = map[string]string{"archive": "archive", "trash": "trash", "junk": "junk", "inbox": "inbox", "seen": "read", "unseen": "unread", "star": "star", "unstar": "unstar"}

func (c *mailCLI) run(ctx context.Context, cmd string, args []string) error {
	if change := changes[cmd]; change != "" {
		if len(args) == 0 {
			return errors.New("give the id of one or more mails, from: atriumd mail list")
		}
		return c.done(c.call(ctx, "change_mail", map[string]any{"ids": args, "change": change}, nil))
	}
	switch cmd {
	case "boxes":
		return c.showBoxes(ctx)
	case "list", "search":
		return c.list(ctx, cmd == "search", args)
	case "read":
		return c.read(ctx, args)
	case "file":
		return c.file(ctx, args)
	case "send", "draft", "prepare":
		return c.write(ctx, cmd, args)
	case "add":
		return c.add(ctx, args)
	case "set":
		return c.set(ctx, args)
	case "move":
		if len(args) < 2 {
			return errors.New("give the id of a folder and of one or more mails")
		}
		return c.done(c.call(ctx, "change_mail", map[string]any{"ids": args[1:], "change": "move", "folder_id": args[0]}, nil))
	case "folders", "reconnect", "remove":
		if len(args) != 1 {
			return errors.New("give one mailbox")
		}
		b, err := c.box(ctx, args[0])
		if err != nil {
			return err
		}
		id := map[string]any{"mailbox_id": b.ID}
		switch cmd {
		case "reconnect":
			return c.done(c.call(ctx, "reconnect_mailbox", id, nil))
		case "remove":
			return c.ask(ctx, "remove_mailbox", id)
		}
		var list []struct {
			ID, Name, Role string
			Unread, Total  int
		}
		if err = c.call(ctx, "list_mail_folders", id, &list); err != nil {
			return err
		}
		if c.json {
			return c.dump(list)
		}
		w := tabwriter.NewWriter(c.out, 0, 4, 2, ' ', 0)
		for _, f := range list {
			fmt.Fprintf(w, "%s\t%s\t%d unread\t%d\n", f.ID, plain(f.Name), f.Unread, f.Total)
		}
		return w.Flush()
	}
	return c.runExtra(ctx, cmd, args)
}

// file saves a file of a mail in the folder where the command runs.
func (c *mailCLI) file(ctx context.Context, args []string) error {
	folder := "."
	if i := slices.Index(args, "--to"); i >= 0 {
		if i+1 >= len(args) {
			return errors.New("give a folder after --to")
		}
		folder = args[i+1]
		args = slices.Delete(slices.Clone(args), i, i+2)
	}
	if len(args) == 0 || len(args) > 2 {
		return errors.New("give the id of a mail, and the name of the file when it has more than one")
	}
	in := map[string]any{"id": args[0], "folder": folder}
	if len(args) == 2 {
		in["name"] = args[1]
	}
	var saved struct {
		Path string `json:"path"`
		Size int64  `json:"size"`
	}
	if err := c.call(ctx, "download_mail_file", in, &saved); err != nil {
		return err
	}
	if c.json {
		return c.dump(saved)
	}
	_, err := fmt.Fprintln(c.out, plain(saved.Path))
	return err
}

func (c *mailCLI) done(err error) error {
	if err == nil {
		if c.json {
			return c.dump(map[string]bool{"ok": true})
		}
		_, err = fmt.Fprintln(c.out, "Done.")
	}
	return err
}

// plain takes away control characters: a mail must not be able to steer the terminal.
func plain(s string) string {
	return strings.Map(func(r rune) rune {
		if r != '\n' && r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			return -1
		}
		return r
	}, s)
}

func (c *mailCLI) showBoxes(ctx context.Context) error {
	if c.json {
		var all any
		if err := c.call(ctx, "list_mailboxes", nil, &all); err != nil {
			return err
		}
		return c.dump(all)
	}
	list, err := c.boxes(ctx)
	if err != nil {
		return err
	}
	w := tabwriter.NewWriter(c.out, 0, 4, 2, ' ', 0)
	for _, b := range list {
		state := b.State
		if b.Error != "" {
			state += ": " + b.Error
		}
		if b.Group != "" {
			state += ", in group " + b.Group
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%d unread\t%s\n", b.ID, plain(b.Name), b.Email, b.Unread, plain(state))
	}
	return w.Flush()
}

type cliMail struct {
	ID       string `json:"id"`
	Subject  string `json:"subject"`
	From     any    `json:"from"`
	Date     int64  `json:"date"`
	DateText string `json:"date_text"`
	Unread   bool   `json:"unread"`
	Text     string `json:"text"`
	Snippet  string `json:"snippet"`
	Folder   string `json:"folder"`
	Files    []struct {
		Name   string
		Inline bool
	} `json:"attachments"`
	To []struct{ Name, Email string } `json:"to"`
}

func (m cliMail) sender() string {
	switch f := m.From.(type) {
	case string:
		return f
	case map[string]any:
		if name, _ := f["name"].(string); name != "" {
			return name
		}
		email, _ := f["email"].(string)
		return email
	}
	return ""
}

func (m cliMail) when() string {
	if m.Date > 0 {
		return time.UnixMilli(m.Date).Format("2006-01-02 15:04")
	}
	return m.DateText
}

func (c *mailCLI) list(ctx context.Context, search bool, args []string) error {
	fs := flag.NewFlagSet("list", flag.ContinueOnError)
	unread, starred, server, all := fs.Bool("unread", false, ""), fs.Bool("starred", false, ""), fs.Bool("server", false, ""), fs.Bool("all", false, "")
	folder, limit := fs.String("folder", "", ""), fs.Int("n", 25, "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	in := map[string]any{"unread_only": *unread, "starred_only": *starred, "search_server": *server, "limit": *limit}
	if slices.Contains([]string{"", "inbox", "sent", "drafts", "archive", "junk", "trash"}, *folder) {
		in["folder"] = *folder
	} else {
		in["folder_id"] = *folder
	}
	if len(words) > 0 && (!search || len(words) > 1) {
		b, err := c.box(ctx, words[0])
		if err == nil {
			in["mailbox_id"] = b.ID
			words = words[1:]
		} else if !search {
			return err
		}
	}
	if search {
		if len(words) == 0 {
			return errors.New("give the words to search for")
		}
		in["query"] = strings.Join(words, " ")
	} else if len(words) > 0 {
		return errors.New("give at most one mailbox")
	}
	var res struct {
		Messages    []json.RawMessage `json:"messages"`
		More        bool              `json:"more"`
		NotIncluded []struct {
			MailboxID string `json:"mailbox_id"`
			Name      string `json:"name"`
		} `json:"not_included"`
		Web []struct {
			Name string `json:"name"`
			At   int64  `json:"checked_at"`
		} `json:"web_mailboxes,omitempty"`
		NotSearched []struct {
			Name  string `json:"name"`
			Error string `json:"error"`
		} `json:"not_searched,omitempty"`
		Partly []string `json:"partly_searched,omitempty"`
	}
	if err = c.call(ctx, "list_mail", in, &res); err != nil {
		return err
	}
	var problems []error
	if *all {
		// The page of one mailbox at a time: ten of them at once is heavy.
		for _, b := range res.NotIncluded {
			in["mailbox_id"] = b.MailboxID
			var one struct{ Messages []json.RawMessage }
			if err = c.call(ctx, "list_mail", in, &one); err != nil {
				problems = append(problems, fmt.Errorf("%s: %w", b.Name, err))
				continue
			}
			res.Messages = append(res.Messages, one.Messages...)
		}
		res.NotIncluded = nil
	}
	if c.json {
		return errors.Join(c.dump(res), errors.Join(problems...))
	}
	w := tabwriter.NewWriter(c.out, 0, 4, 2, ' ', 0)
	for _, raw := range res.Messages {
		var m cliMail
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		mark := " "
		if m.Unread {
			mark = "*"
		}
		subject := short(m.Subject, 70)
		if at := strings.LastIndex(m.Folder, " > "); m.Folder != "" {
			subject += " [" + short(m.Folder[max(0, at+2):], 30) + "]"
		}
		fmt.Fprintf(w, "%s %s\t%s\t%s\t%s\n", mark, m.ID, m.when(), short(m.sender(), 26), subject)
	}
	if err = w.Flush(); err != nil {
		return err
	}
	for _, b := range res.NotSearched {
		fmt.Fprintf(c.out, "Not searched: %s. %s\n", plain(b.Name), plain(b.Error))
	}
	if len(res.Partly) > 0 {
		fmt.Fprintf(c.out, "There can be more in: %s. Use --server to look in everything.\n", plain(strings.Join(res.Partly, ", ")))
	}
	for _, b := range res.NotIncluded {
		fmt.Fprintf(c.out, "Not shown: %s, which was not opened in Atrium yet. Use its name, or --all.\n", plain(b.Name))
	}
	for _, b := range res.Web {
		fmt.Fprintf(c.out, "%s: as it was at %s. Use its name for now.\n", plain(b.Name), when(b.At))
	}
	return errors.Join(problems...)
}

func short(s string, most int) string {
	r := []rune(strings.Join(strings.Fields(plain(s)), " "))
	if len(r) > most {
		return string(r[:most-1]) + "…"
	}
	return string(r)
}

func (c *mailCLI) read(ctx context.Context, args []string) error {
	if len(args) != 1 {
		return errors.New("give the id of one mail, from: atriumd mail list")
	}
	var raw json.RawMessage
	if err := c.call(ctx, "read_mail", map[string]any{"id": args[0]}, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var m cliMail
	if err := json.Unmarshal(raw, &m); err != nil {
		return err
	}
	fmt.Fprintf(c.out, "From:    %s\nDate:    %s\nSubject: %s\n", short(m.sender(), 200), m.when(), short(m.Subject, 300))
	for _, f := range m.Files {
		if !f.Inline {
			fmt.Fprintf(c.out, "File:    %s\n", plain(f.Name))
		}
	}
	_, err := fmt.Fprintf(c.out, "\n%s\n", plain(m.Text))
	return err
}

func (c *mailCLI) write(ctx context.Context, cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	var to, cc, bcc many
	fs.Var(&to, "to", "")
	fs.Var(&cc, "cc", "")
	fs.Var(&bcc, "bcc", "")
	subject, reply := fs.String("subject", "", ""), fs.String("reply", "", "")
	replyAll, change := fs.Bool("reply-all", false, ""), fs.String("change", "", "")
	var files []string // not many: a name can have a comma
	fs.Func("file", "", func(v string) error { files = append(files, v); return nil })
	forward := fs.String("forward", "", "")
	rev := fs.Int64("rev", 0, "")
	at, remind := fs.String("at", "", ""), fs.Int("remind", 0, "")
	// "-" is the text from stdin, not a flag.
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(words) == 0 {
		return errors.New("give the mailbox to send from")
	}
	b, err := c.box(ctx, words[0])
	if err != nil {
		return err
	}
	text := strings.Join(words[1:], " ")
	if text == "-" {
		raw, err := io.ReadAll(io.LimitReader(c.in, 1<<19))
		if err != nil {
			return err
		}
		text = string(raw)
	}
	in := map[string]any{"mailbox_id": b.ID, "to": to, "cc": cc, "bcc": bcc, "subject": *subject, "text": text, "reply_to_id": *reply, "forward_id": *forward}
	if len(files) > 0 {
		in["files"] = files
	}
	if cmd == "draft" {
		in["reply_all"], in["draft_id"] = *replyAll, *change
		return c.done(c.call(ctx, "draft_mail", in, nil))
	}
	in["remind_days"] = *remind
	if cmd == "prepare" {
		in["reply_all"], in["prepared_id"], in["rev"] = *replyAll, *change, *rev
		var raw json.RawMessage
		if err = c.call(ctx, "prepare_mail", in, &raw); err != nil {
			return err
		}
		if c.json {
			return c.dump(raw)
		}
		var p struct {
			ID  string
			Rev int64
		}
		if err = json.Unmarshal(raw, &p); err != nil {
			return err
		}
		_, err = fmt.Fprintf(c.out, "Ready to look at in the outbox of Atrium: %s (rev %d)\n", p.ID, p.Rev)
		return err
	}
	if *at != "" {
		in["send_at"] = *at
		return c.ask(ctx, "schedule_mail", in)
	}
	return c.ask(ctx, "send_mail", in)
}

func (c *mailCLI) add(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("add", flag.ContinueOnError)
	session, imap, smtp, user := fs.String("session-of", "", ""), fs.String("imap", "", ""), fs.String("smtp", "", ""), fs.String("username", "", "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(words) < 2 {
		return errors.New("give a provider and one or more addresses, such as: atriumd mail add outlook me@example.com=Work")
	}
	var of string
	if *session != "" {
		b, err := c.box(ctx, *session)
		if err != nil {
			return err
		}
		of = b.ID
	}
	var list []map[string]any
	for _, w := range words[1:] {
		email, name, _ := strings.Cut(w, "=")
		m := map[string]any{"provider": words[0], "email": email, "name": name, "session_of": of, "username": *user}
		for key, value := range map[string]string{"imap": *imap, "smtp": *smtp} {
			if value == "" {
				continue
			}
			host, port, ok := strings.Cut(value, ":")
			var n int
			if _, err = fmt.Sscan(port, &n); !ok || err != nil {
				return fmt.Errorf("--%s looks like mail.example.com:993", key)
			}
			security := "tls"
			if n == 143 || n == 587 {
				security = "starttls"
			}
			m[key] = map[string]any{"host": host, "port": n, "security": security}
		}
		list = append(list, m)
	}
	return c.ask(ctx, "add_mailboxes", map[string]any{"mailboxes": list})
}

func (c *mailCLI) set(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("set", flag.ContinueOnError)
	name, color, notify, position := fs.String("name", "", ""), fs.String("color", "", ""), fs.String("notify", "", ""), fs.Int("position", 0, "")
	logo, sender := fs.String("logo", "", ""), fs.String("sender", "", "")
	group := fs.String("group", "", "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(words) != 1 {
		return errors.New("give one mailbox")
	}
	b, err := c.box(ctx, words[0])
	if err != nil {
		return err
	}
	in := map[string]any{"mailbox_id": b.ID}
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "name":
			in["name"] = *name
		case "color":
			in["color"] = *color
		case "sender":
			in["sender"] = *sender
		case "logo":
			in["logo"] = *logo
		case "position":
			in["position"] = *position
		case "group":
			in["group"] = *group
		case "notify":
			if *notify != "on" && *notify != "off" {
				err = errors.New("--notify is on or off")
			}
			in["notify"] = *notify == "on"
		}
	})
	if err != nil {
		return err
	}
	if len(in) == 1 {
		return errors.New("say what to change: --name, --sender, --color, --logo, --position, --group or --notify")
	}
	return c.done(c.call(ctx, "update_mailbox", in, nil))
}

// ask starts something that can need a yes in Atrium, and waits for the answer.
func (c *mailCLI) ask(ctx context.Context, tool string, in map[string]any) error {
	var res struct{ ID, Status, Error string }
	if err := c.call(ctx, tool, in, &res); err != nil {
		return err
	}
	return c.follow(ctx, res.ID, res.Status)
}

// follow waits until the person answered a request.
func (c *mailCLI) follow(ctx context.Context, id, status string) error {
	res := struct{ ID, Status, Error string }{ID: id, Status: status}
	if res.Status == StatusWaiting && !c.json {
		fmt.Fprintln(c.out, "Atrium asks you to confirm this…")
	}
	for res.Status == StatusWaiting || res.Status == StatusAccepted {
		if err := c.call(ctx, "check_request", map[string]any{"request_id": res.ID}, &res); err != nil {
			return err
		}
	}
	switch res.Status {
	case StatusDone, "sent", "planned":
		return c.done(nil)
	case StatusFailed:
		return errors.New(res.Error)
	}
	return fmt.Errorf("not done: the request is %s", res.Status)
}
