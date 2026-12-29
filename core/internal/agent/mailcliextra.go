package agent

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/IAMichan/atrium/core/internal/mail"
)

const mailUsageExtra = `
  atriumd mail overview                       unread, waiting for an answer, planned and today
  atriumd mail thread <id> [--server]         the whole conversation of a mail
  atriumd mail inspect <id>                   sign-in code, trackers and warnings
  atriumd mail invite <id> [yes|maybe|no]     a calendar invitation: read it, or answer it [--lang nl]
  atriumd mail planned                        outbox, snoozed mail and reminders
  atriumd mail replan <id> "friday 9:00"      another time for a mail in the outbox
  atriumd mail send-now|cancel <id>           cancel keeps it with the drafts
  atriumd mail snooze "tomorrow 8:00" <id>... and: unsnooze <id>...
  atriumd mail remind <id> <days>             when nobody answers a sent mail; 0 days ends a reminder
  atriumd mail newsletters [mailbox]          mailing lists, and how many you ever opened
  atriumd mail unsubscribe <id>
  atriumd mail people <words or address>
  atriumd mail files [words] [--kind pdf] [--from name] [--after 2026-01-31] [--before 2026-02-28] [--box <mailbox>] [-n 50]
  atriumd mail rules                          the rules, and: rules log
  atriumd mail rules add|try --from|--to|--subject|--text <words> [--files yes|no] [--list yes|no] [--box <mailbox>] [--name N]
        [--archive] [--trash] [--folder <id>] [--read] [--star] [--notify never|always] [--stop]
  atriumd mail rules remove <id>              and: rules undo <n>... or rules undo --rule <id>
  atriumd mail templates                      and: templates add <name> --subject "..." [text or -], templates remove <id>
  atriumd mail templates fill <id> [--box <mailbox>] [--to a@b.nl] [--lang nl]
  atriumd mail signature <mailbox> [text, or - for stdin]`

func (c *mailCLI) runExtra(ctx context.Context, cmd string, args []string) error {
	one := func(what string) (string, error) {
		if len(args) != 1 {
			return "", errors.New("give " + what)
		}
		return args[0], nil
	}
	const aMail = "the id of one mail, from: atriumd mail list"
	switch cmd {
	case "overview":
		return c.overview(ctx)
	case "planned":
		return c.planned(ctx)
	case "thread":
		fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
		server := fs.Bool("server", false, "")
		words, err := parse(fs, args)
		if err != nil || len(words) != 1 {
			return errors.Join(err, errors.New("give "+aMail))
		}
		var list []json.RawMessage
		if err = c.call(ctx, "read_mail_conversation", map[string]any{"id": words[0], "search_server": *server}, &list); err != nil {
			return err
		}
		return c.mails(list, list)
	case "inspect":
		id, err := one(aMail)
		if err != nil {
			return err
		}
		return c.inspect(ctx, id)
	case "invite":
		return c.invite(ctx, args)
	case "replan":
		if len(args) < 2 {
			return errors.New("give the id of a planned mail and a time")
		}
		return c.ask(ctx, "change_planned_mail", map[string]any{"id": args[0], "action": "time", "send_at": strings.Join(args[1:], " ")})
	case "send-now", "cancel":
		id, err := one("the id of one planned mail, from: atriumd mail planned")
		if err != nil {
			return err
		}
		if cmd == "cancel" {
			return c.done(c.call(ctx, "change_planned_mail", map[string]any{"id": id, "action": "cancel"}, nil))
		}
		return c.ask(ctx, "change_planned_mail", map[string]any{"id": id, "action": "send_now"})
	case "snooze":
		if len(args) < 2 {
			return errors.New("give a time in quotes and the id of one or more mails")
		}
		return c.done(c.call(ctx, "snooze_mail", map[string]any{"until": args[0], "ids": args[1:]}, nil))
	case "unsnooze":
		if len(args) == 0 {
			return errors.New("give the id of one or more mails, from: atriumd mail planned")
		}
		return c.done(c.call(ctx, "snooze_mail", map[string]any{"ids": args}, nil))
	case "remind":
		if len(args) != 2 {
			return errors.New("give the id of a sent mail, or of a reminder, and a number of days")
		}
		days, err := strconv.Atoi(args[1])
		if err != nil {
			return errors.New("the number of days is a number")
		}
		key := "id"
		if strings.HasPrefix(args[0], "w") && !strings.HasPrefix(args[0], webIDPrefix) {
			key = "reminder_id"
		}
		return c.done(c.call(ctx, "remind_mail", map[string]any{key: args[0], "days": days}, nil))
	case "newsletters":
		return c.newsletters(ctx, args)
	case "unsubscribe":
		id, err := one(aMail)
		if err != nil {
			return err
		}
		var res struct{ ID, Status, Way, URL string }
		var raw json.RawMessage
		if err = c.call(ctx, "unsubscribe_mail", map[string]any{"id": id}, &raw); err != nil {
			return err
		}
		if err = json.Unmarshal(raw, &res); err != nil {
			return err
		}
		if res.Way == "web" {
			if c.json {
				return c.dump(raw)
			}
			_, err = fmt.Fprintf(c.out, "This list can only be left on its own page. Open it when you trust it:\n%s\n", plain(res.URL))
			return err
		}
		return c.follow(ctx, res.ID, res.Status)
	case "people":
		return c.who(ctx, strings.Join(args, " "))
	case "files":
		return c.files(ctx, args)
	case "rules":
		return c.rules(ctx, args)
	case "templates":
		return c.templates(ctx, args)
	case "signature":
		return c.signature(ctx, args)
	}
	return fmt.Errorf("unknown command %q; see: atriumd mail help", cmd)
}

// invite shows a calendar invitation, or answers it.
func (c *mailCLI) invite(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("invite", flag.ContinueOnError)
	lang := fs.String("lang", "", "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	if len(words) == 2 {
		return c.ask(ctx, "answer_mail_invitation", map[string]any{"id": words[0], "answer": words[1], "language": *lang})
	}
	if len(words) != 1 {
		return errors.New("give the id of one mail, and to answer it: yes, maybe or no")
	}
	var raw json.RawMessage
	if err = c.call(ctx, "read_mail_invitation", map[string]any{"id": words[0]}, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var in mail.Invite
	if err = json.Unmarshal(raw, &in); err != nil {
		return err
	}
	at := in.Day
	switch {
	case in.Start > 0:
		at = when(in.Start)
		if in.End > in.Start {
			at += " - " + when(in.End)
		}
	case in.LastDay != "" && in.LastDay != in.Day:
		at += " - " + in.LastDay
	}
	return c.table(func(w io.Writer) {
		line := func(name, text string) {
			if text != "" {
				fmt.Fprintf(w, "%s\t%s\n", name, short(text, 300))
			}
		}
		line("What", in.Title)
		line("When", at)
		line("Where", in.Place)
		if in.Organizer != nil {
			line("From", strings.TrimSpace(in.Organizer.Name+" <"+in.Organizer.Email+">"))
		}
		line("Link", in.Link)
		line("Warning", in.Warning)
		if in.Answer != nil {
			line("You said", in.Answer.Said)
		}
	})
}

// webIDPrefix starts the id of a mail in a web mailbox.
const webIDPrefix = "web:"

func when(ms int64) string { return time.UnixMilli(ms).Format("2006-01-02 15:04") }

func (c *mailCLI) table(fill func(w io.Writer)) error {
	w := tabwriter.NewWriter(c.out, 0, 4, 2, ' ', 0)
	fill(w)
	return w.Flush()
}

func (c *mailCLI) mails(list []json.RawMessage, all any) error {
	if c.json {
		return c.dump(all)
	}
	return c.table(func(w io.Writer) { c.mailLines(w, list) })
}

func (c *mailCLI) mailLines(w io.Writer, list []json.RawMessage) {
	for _, raw := range list {
		var m cliMail
		if json.Unmarshal(raw, &m) != nil {
			continue
		}
		mark := " "
		if m.Unread {
			mark = "*"
		}
		fmt.Fprintf(w, "%s %s\t%s\t%s\t%s\n", mark, m.ID, m.when(), short(m.sender(), 26), short(m.Subject, 70))
	}
}

type cliPlanned struct {
	ID, State, Error string
	SendAt           int64 `json:"send_at"`
	Mail             struct {
		Subject string
		To      []struct{ Name, Email string }
	}
}

type cliReminder struct {
	ID, Subject, State string
	People             []string
	Due                int64
	SentAt             int64 `json:"sent_at"`
}

func (c *mailCLI) plannedLines(w io.Writer, list []cliPlanned) {
	for _, p := range list {
		to := ""
		if len(p.Mail.To) > 0 {
			to = p.Mail.To[0].Email
		}
		state := p.State
		if p.Error != "" {
			state += ": " + p.Error
		}
		at := "-" // one to look at first has no time
		if p.SendAt > 0 {
			at = when(p.SendAt)
		}
		fmt.Fprintf(w, "  %s\t%s\t%s\t%s\t%s\n", p.ID, at, short(to, 30), short(p.Mail.Subject, 50), short(state, 100))
	}
}

func (c *mailCLI) reminderLines(w io.Writer, list []cliReminder) {
	for _, r := range list {
		fmt.Fprintf(w, "  %s\t%s\t%s\t%s\t%s\n", r.ID, when(r.Due), short(strings.Join(r.People, ", "), 30), short(r.Subject, 50), r.State)
	}
}

func (c *mailCLI) planned(ctx context.Context) error {
	var raw json.RawMessage
	if err := c.call(ctx, "list_planned_mail", nil, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var all struct {
		Outbox  []cliPlanned
		Snoozed []json.RawMessage
		Waiting []cliReminder `json:"waiting_for_answer"`
	}
	if err := json.Unmarshal(raw, &all); err != nil {
		return err
	}
	if len(all.Outbox)+len(all.Snoozed)+len(all.Waiting) == 0 {
		_, err := fmt.Fprintln(c.out, "Nothing is planned.")
		return err
	}
	return c.table(func(w io.Writer) {
		if len(all.Outbox) > 0 {
			fmt.Fprintln(w, "To send:")
			c.plannedLines(w, all.Outbox)
		}
		if len(all.Snoozed) > 0 {
			fmt.Fprintln(w, "Snoozed:")
			for _, raw := range all.Snoozed {
				var m struct {
					cliMail
					Until int64 `json:"snoozed_until"`
				}
				if json.Unmarshal(raw, &m) == nil {
					fmt.Fprintf(w, "  %s\t%s\t%s\t%s\n", m.ID, when(m.Until), short(m.sender(), 30), short(m.Subject, 50))
				}
			}
		}
		if len(all.Waiting) > 0 {
			fmt.Fprintln(w, "Waiting for an answer:")
			c.reminderLines(w, all.Waiting)
		}
	})
}

func (c *mailCLI) overview(ctx context.Context) error {
	var raw json.RawMessage
	if err := c.call(ctx, "mail_overview", nil, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var o struct {
		Unread struct {
			Total, Lists int
			Mailboxes    []struct {
				Name   string
				Unread int
			}
			Messages []json.RawMessage
		}
		Waiting struct {
			Due  []cliReminder
			Open int
		}
		Planned []cliPlanned
		Snoozed struct {
			Today []json.RawMessage
			Total int
		}
		Today   struct{ Received, Sent, Starred int }
		Trouble []struct{ Text string }
	}
	if err := json.Unmarshal(raw, &o); err != nil {
		return err
	}
	return c.table(func(w io.Writer) {
		fmt.Fprintf(w, "%d unread. Today %d came in and you sent %d.\n", o.Unread.Total, o.Today.Received, o.Today.Sent)
		for _, b := range o.Unread.Mailboxes {
			fmt.Fprintf(w, "  %s\t%d\n", short(b.Name, 40), b.Unread)
		}
		for _, t := range o.Trouble {
			fmt.Fprintf(w, "Look at this: %s\n", short(t.Text, 200))
		}
		if len(o.Unread.Messages) > 0 {
			fmt.Fprintln(w, "\nUnread from people:")
			c.mailLines(w, o.Unread.Messages)
		}
		if o.Unread.Lists > 0 {
			fmt.Fprintf(w, "And %d from newsletters and lists.\n", o.Unread.Lists)
		}
		if len(o.Waiting.Due) > 0 {
			fmt.Fprintln(w, "\nNobody answered:")
			c.reminderLines(w, o.Waiting.Due)
		}
		if o.Waiting.Open > 0 {
			fmt.Fprintf(w, "%d sent mails still have time for an answer.\n", o.Waiting.Open)
		}
		if len(o.Planned) > 0 {
			fmt.Fprintln(w, "\nTo send:")
			c.plannedLines(w, o.Planned)
		}
		if len(o.Snoozed.Today) > 0 {
			fmt.Fprintln(w, "\nComes back today:")
			c.mailLines(w, o.Snoozed.Today)
		}
	})
}

func (c *mailCLI) inspect(ctx context.Context, id string) error {
	var raw json.RawMessage
	if err := c.call(ctx, "inspect_mail", map[string]any{"id": id}, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var i struct {
		Code     *struct{ Text string }
		Trackers []struct{ Name, Host string }
		Warnings []struct{ Level, Text string }
		List     *struct{ Way, To string }
	}
	if err := json.Unmarshal(raw, &i); err != nil {
		return err
	}
	if i.Code != nil {
		fmt.Fprintf(c.out, "Code:       %s\n", plain(i.Code.Text))
	}
	for _, w := range i.Warnings {
		label := "Note:      "
		if w.Level == "caution" {
			label = "Look twice:"
		}
		fmt.Fprintf(c.out, "%s %s\n", label, plain(w.Text))
	}
	for _, t := range i.Trackers {
		fmt.Fprintf(c.out, "Tracker:    %s (%s)\n", plain(t.Name), plain(t.Host))
	}
	if i.List != nil {
		fmt.Fprintf(c.out, "List:       atriumd mail unsubscribe %s\n", id)
	}
	if i.Code == nil && len(i.Warnings)+len(i.Trackers) == 0 && i.List == nil {
		fmt.Fprintln(c.out, "Nothing stands out.")
	}
	return nil
}

func (c *mailCLI) newsletters(ctx context.Context, args []string) error {
	in := map[string]any{}
	if len(args) > 1 {
		return errors.New("give at most one mailbox")
	}
	if len(args) == 1 {
		b, err := c.box(ctx, args[0])
		if err != nil {
			return err
		}
		in["mailbox_id"] = b.ID
	}
	var list []struct {
		From                        struct{ Name, Email string }
		Count, Unread, Opened, Read int
		Last                        int64
		MessageID                   string `json:"message_id"`
		LeftAt                      int64  `json:"left_at"`
	}
	var raw json.RawMessage
	if err := c.call(ctx, "list_newsletters", in, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		return err
	}
	return c.table(func(w io.Writer) {
		for _, n := range list {
			name := n.From.Name
			if name == "" {
				name = n.From.Email
			}
			left := ""
			if n.LeftAt > 0 {
				left = "unsubscribed " + when(n.LeftAt)
			}
			fmt.Fprintf(w, "%s\t%s\t%d mails\t%d unread\t%d opened\t%s\t%s\n", n.MessageID, short(name, 30), n.Count, n.Unread, n.Opened, when(n.Last), left)
		}
	})
}

func (c *mailCLI) who(ctx context.Context, what string) error {
	if strings.TrimSpace(what) == "" {
		return errors.New("give a part of a name, or an address")
	}
	key := "query"
	if strings.Contains(what, "@") && !strings.Contains(what, " ") {
		key = "email"
	}
	var raw json.RawMessage
	if err := c.call(ctx, "find_mail_people", map[string]any{key: what}, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	type known struct {
		Name, Email    string
		Received, Sent int
		First, Last    int64
	}
	if key == "query" {
		var list []known
		if err := json.Unmarshal(raw, &list); err != nil {
			return err
		}
		return c.table(func(w io.Writer) {
			for _, k := range list {
				fmt.Fprintf(w, "%s\t%s\tfrom %d\tto %d\t%s\n", short(k.Name, 40), plain(k.Email), k.Received, k.Sent, when(k.Last))
			}
		})
	}
	var p struct {
		known
		Files    []cliFile
		Messages []json.RawMessage
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return err
	}
	if p.Received+p.Sent == 0 {
		_, err := fmt.Fprintln(c.out, "No mail with this address on this computer.")
		return err
	}
	return c.table(func(w io.Writer) {
		fmt.Fprintf(w, "%s <%s>\n%d mails from them, %d to them, from %s to %s\n\n", short(p.Name, 60), plain(p.Email), p.Received, p.Sent, when(p.First), when(p.Last))
		c.mailLines(w, p.Messages)
		if len(p.Files) > 0 {
			fmt.Fprintln(w, "\nFiles:")
			fileLines(w, p.Files)
		}
	})
}

type cliFile struct {
	MessageID string `json:"message_id"`
	Name      string
	Size      int64
	Date      int64
	From      struct{ Name, Email string }
}

func fileLines(w io.Writer, list []cliFile) {
	for _, f := range list {
		from := f.From.Name
		if from == "" {
			from = f.From.Email
		}
		fmt.Fprintf(w, "%s\t%s\t%s\t%d kB\t%s\n", f.MessageID, when(f.Date), short(from, 26), (f.Size+1023)/1024, short(f.Name, 80))
	}
}

func (c *mailCLI) files(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("files", flag.ContinueOnError)
	kind, from, after, before := fs.String("kind", "", ""), fs.String("from", "", ""), fs.String("after", "", ""), fs.String("before", "", "")
	box, limit := fs.String("box", "", ""), fs.Int("n", 50, "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	in := map[string]any{"query": strings.Join(words, " "), "kind": *kind, "from": *from, "after": *after, "before_date": *before, "limit": *limit}
	if *box != "" {
		b, err := c.box(ctx, *box)
		if err != nil {
			return err
		}
		in["mailbox_id"] = b.ID
	}
	var raw json.RawMessage
	if err = c.call(ctx, "find_mail_files", in, &raw); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	var page struct {
		Files []cliFile
		More  bool
	}
	if err = json.Unmarshal(raw, &page); err != nil {
		return err
	}
	return c.table(func(w io.Writer) {
		fileLines(w, page.Files)
		if page.More {
			fmt.Fprintln(w, "There are more; use -n or other words.")
		}
	})
}

func (c *mailCLI) rules(ctx context.Context, args []string) error {
	what := ""
	if len(args) > 0 {
		what, args = args[0], args[1:]
	}
	switch what {
	case "", "log":
		return c.showRules(ctx, what == "log")
	case "remove":
		if len(args) != 1 {
			return errors.New("give the id of one rule, from: atriumd mail rules")
		}
		return c.ask(ctx, "remove_mail_rule", map[string]any{"rule_id": args[0]})
	case "undo":
		fs := flag.NewFlagSet("undo", flag.ContinueOnError)
		rule := fs.String("rule", "", "")
		words, err := parse(fs, args)
		if err != nil {
			return err
		}
		var log []int64
		for _, w := range words {
			n, err := strconv.ParseInt(w, 10, 64)
			if err != nil {
				return errors.New("give numbers from: atriumd mail rules log")
			}
			log = append(log, n)
		}
		var res struct{ Undone int }
		if err = c.call(ctx, "undo_mail_rules", map[string]any{"log": log, "rule_id": *rule}, &res); err != nil {
			return err
		}
		if c.json {
			return c.dump(map[string]int{"undone": res.Undone})
		}
		_, err = fmt.Fprintf(c.out, "Undone: %d.\n", res.Undone)
		return err
	case "add", "try":
		rule, err := c.readRule(ctx, args)
		if err != nil {
			return err
		}
		if what == "add" {
			return c.ask(ctx, "save_mail_rule", map[string]any{"rule": rule})
		}
		var raw json.RawMessage
		if err = c.call(ctx, "try_mail_rule", map[string]any{"rule": rule}, &raw); err != nil {
			return err
		}
		if c.json {
			return c.dump(raw)
		}
		var t struct {
			Checked, Hits, Unknown int
			Messages               []json.RawMessage
		}
		if err = json.Unmarshal(raw, &t); err != nil {
			return err
		}
		return c.table(func(w io.Writer) {
			fmt.Fprintf(w, "This rule would hit %d of the %d mails in the inbox.\n", t.Hits, t.Checked)
			if t.Unknown > 0 {
				fmt.Fprintf(w, "Of %d more the text is not on this computer.\n", t.Unknown)
			}
			c.mailLines(w, t.Messages)
		})
	}
	return errors.New("use rules, rules log, rules add, rules try, rules remove or rules undo")
}

// triState is a flag that can also be left out.
type triState struct{ value *bool }

func (y *triState) String() string { return "" }
func (y *triState) Set(v string) error {
	if v != "yes" && v != "no" {
		return errors.New("use yes or no")
	}
	on := v == "yes"
	y.value = &on
	return nil
}

func (c *mailCLI) readRule(ctx context.Context, args []string) (map[string]any, error) {
	fs := flag.NewFlagSet("rule", flag.ContinueOnError)
	var from, to, subject, text many
	var files, list triState
	fs.Var(&from, "from", "")
	fs.Var(&to, "to", "")
	fs.Var(&subject, "subject", "")
	fs.Var(&text, "text", "")
	fs.Var(&files, "files", "")
	fs.Var(&list, "list", "")
	box, name, folder, notify := fs.String("box", "", ""), fs.String("name", "", ""), fs.String("folder", "", ""), fs.String("notify", "", "")
	archive, trash, read, star, stop := fs.Bool("archive", false, ""), fs.Bool("trash", false, ""), fs.Bool("read", false, ""), fs.Bool("star", false, ""), fs.Bool("stop", false, "")
	words, err := parse(fs, args)
	if err != nil {
		return nil, err
	}
	if len(words) > 0 {
		return nil, fmt.Errorf("what is %q? Give conditions such as --from and actions such as --archive", words[0])
	}
	move := ""
	switch {
	case *archive && *trash:
		return nil, errors.New("choose --archive or --trash")
	case *archive:
		move = "archive"
	case *trash:
		move = "trash"
	}
	rule := map[string]any{
		"name": *name, "stop": *stop,
		"when": map[string]any{"from": from, "to": to, "subject": subject, "text": text, "has_files": files.value, "list": list.value},
		"then": map[string]any{"move": move, "folder_id": *folder, "read": *read, "star": *star, "notify": *notify},
	}
	if *box != "" {
		b, err := c.box(ctx, *box)
		if err != nil {
			return nil, err
		}
		rule["mailbox_id"] = b.ID
	}
	return rule, nil
}

type cliRule struct {
	ID, Name string
	Enabled  bool
	When     map[string]any
	Then     map[string]any
}

// parts writes conditions and actions the way they are typed.
func parts(m map[string]any) string {
	var out []string
	for k, v := range m {
		switch v := v.(type) {
		case []any:
			var list []string
			for _, w := range v {
				list = append(list, fmt.Sprint(w))
			}
			out = append(out, k+" "+strings.Join(list, " or "))
		case bool:
			if v {
				out = append(out, k)
			} else {
				out = append(out, "no "+k)
			}
		default:
			out = append(out, k+" "+fmt.Sprint(v))
		}
	}
	slices.Sort(out)
	return strings.Join(out, ", ")
}

func (c *mailCLI) showRules(ctx context.Context, log bool) error {
	var raw json.RawMessage
	if err := c.call(ctx, "list_mail_rules", nil, &raw); err != nil {
		return err
	}
	var all struct {
		Rules []cliRule
		Log   []struct {
			N, At    int64
			RuleName string `json:"rule_name"`
			Mail     struct{ Subject string }
			Did      map[string]any
			Error    string
			Undone   bool
		}
	}
	if err := json.Unmarshal(raw, &all); err != nil {
		return err
	}
	if c.json {
		return c.dump(raw)
	}
	return c.table(func(w io.Writer) {
		if !log {
			if len(all.Rules) == 0 {
				fmt.Fprintln(w, "There are no rules.")
			}
			for _, r := range all.Rules {
				state := ""
				if !r.Enabled {
					state = "off"
				}
				fmt.Fprintf(w, "%s\t%s\t%s\t-> %s\t%s\n", r.ID, short(r.Name, 40), short(parts(r.When), 80), short(parts(r.Then), 60), state)
			}
			return
		}
		for _, l := range all.Log {
			delete(l.Did, "from")
			if l.Did["to"] != nil {
				delete(l.Did, "to")
				l.Did["moved"] = true
			}
			state := l.Error
			if l.Undone {
				state = "undone"
			}
			fmt.Fprintf(w, "%d\t%s\t%s\t%s\t%s\t%s\n", l.N, when(l.At), short(l.RuleName, 30), short(l.Mail.Subject, 50), parts(l.Did), short(state, 80))
		}
	})
}

func (c *mailCLI) templates(ctx context.Context, args []string) error {
	what := ""
	if len(args) > 0 {
		what, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("templates", flag.ContinueOnError)
	subject, box, to, lang := fs.String("subject", "", ""), fs.String("box", "", ""), fs.String("to", "", ""), fs.String("lang", "", "")
	words, err := parse(fs, args)
	if err != nil {
		return err
	}
	if what != "" && len(words) == 0 {
		return errors.New("give a name or an id")
	}
	switch what {
	case "":
		var raw json.RawMessage
		if err = c.call(ctx, "list_mail_templates", nil, &raw); err != nil {
			return err
		}
		if c.json {
			return c.dump(raw)
		}
		var all struct {
			Templates []struct{ ID, Name, Subject string }
		}
		if err = json.Unmarshal(raw, &all); err != nil {
			return err
		}
		return c.table(func(w io.Writer) {
			for _, t := range all.Templates {
				fmt.Fprintf(w, "%s\t%s\t%s\n", t.ID, short(t.Name, 40), short(t.Subject, 80))
			}
		})
	case "add":
		text, err := c.text(words[1:])
		if err != nil {
			return err
		}
		return c.done(c.call(ctx, "save_mail_template", map[string]any{"name": words[0], "subject": *subject, "text": text}, nil))
	case "remove":
		return c.done(c.call(ctx, "save_mail_template", map[string]any{"template_id": words[0], "action": "remove"}, nil))
	case "fill":
		in := map[string]any{"template_id": words[0], "language": *lang}
		if *box != "" {
			b, err := c.box(ctx, *box)
			if err != nil {
				return err
			}
			in["mailbox_id"] = b.ID
		}
		if *to != "" {
			in["to"] = []string{*to}
		}
		var res struct {
			Subject string   `json:"subject"`
			Text    string   `json:"text"`
			Missing []string `json:"missing,omitempty"`
		}
		if err = c.call(ctx, "fill_mail_template", in, &res); err != nil {
			return err
		}
		if c.json {
			return c.dump(res)
		}
		_, err = fmt.Fprintf(c.out, "Subject: %s\n\n%s\n", plain(res.Subject), plain(res.Text))
		return err
	}
	return errors.New("use templates, templates add, templates fill or templates remove")
}

// text is what was typed, or stdin for "-".
func (c *mailCLI) text(words []string) (string, error) {
	text := strings.Join(words, " ")
	if text != "-" {
		return text, nil
	}
	raw, err := io.ReadAll(io.LimitReader(c.in, 1<<19))
	return string(raw), err
}

func (c *mailCLI) signature(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("give one mailbox")
	}
	b, err := c.box(ctx, args[0])
	if err != nil {
		return err
	}
	if len(args) > 1 {
		text, err := c.text(args[1:])
		if err != nil {
			return err
		}
		return c.done(c.call(ctx, "set_mail_signature", map[string]any{"mailbox_id": b.ID, "text": text}, nil))
	}
	var res struct{ Signature struct{ Text, Full string } }
	if err = c.call(ctx, "list_mail_templates", map[string]any{"mailbox_id": b.ID}, &res); err != nil {
		return err
	}
	if c.json {
		return c.dump(map[string]string{"text": res.Signature.Text})
	}
	_, err = fmt.Fprintln(c.out, plain(res.Signature.Full))
	return err
}
