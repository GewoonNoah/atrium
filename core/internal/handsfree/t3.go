package handsfree

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	_ "modernc.org/sqlite" // the driver to read the list of projects
)

// Project is a place where an agent can work.
type Project struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Look is how a thread is doing.
type Look struct {
	// Status is the state of the newest run: idle, running, completed, failed, ...
	Status string
	Run    string
	// Asks is true when the agent waits for an answer, Permission when it waits for a yes to
	// something it wants to do. That yes can only be given in T3 Code.
	Asks, Permission bool
	// Request is the question that it waits for. Questions is empty when it cannot be read.
	Request   string
	Questions []Question
	// Wants is what it asks permission for.
	Wants string
	// Busy is true while work goes on in the background after the run.
	Busy bool
	// Texts are the last answers by run, and Last is the newest.
	Texts map[string]string
	Last  string
	Error string
}

// Coder starts coding agents. It is T3 Code, or something else in a test.
type Coder interface {
	// Installed says whether it is on this computer.
	Installed() bool
	Projects(ctx context.Context) ([]Project, error)
	Start(ctx context.Context, project, prompt string) (thread, run string, err error)
	// Send adds a message to a thread. When the agent asked something, it is the answer.
	Send(ctx context.Context, thread, prompt string) (run string, err error)
	Look(ctx context.Context, thread string) (Look, error)
}

var idShape = regexp.MustCompile(`^[A-Za-z0-9:_-]{1,200}$`)

// T3 works through `t3 thread`, the command that T3 Code has for scripts on the same computer:
// https://github.com/pingdotgg/t3code, docs/user/outside-agents.md. Unlike a prompt link it
// really sends, so a spoken yes always comes first.
type T3 struct {
	// CLI is the program, for a test; empty looks for it.
	CLI string
}

const cliTimeout = 90 * time.Second

func home() string {
	if dir := os.Getenv("T3CODE_HOME"); dir != "" {
		return dir
	}
	dir, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(dir, ".t3")
}

// find looks where T3 Code puts its command. The app of a Mac starts with a short PATH.
func (t *T3) find() string {
	if t.CLI != "" {
		return t.CLI
	}
	exe := "t3"
	if runtime.GOOS == "windows" {
		exe = "t3.cmd"
	}
	places := []string{}
	if h := home(); h != "" {
		places = append(places, filepath.Join(h, "bin", exe))
	}
	if dir, err := os.UserHomeDir(); err == nil {
		places = append(places, filepath.Join(dir, ".local", "bin", exe))
	}
	for _, p := range places {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	p, err := exec.LookPath(exe)
	if err != nil {
		return ""
	}
	return p
}

func (t *T3) Installed() bool { return t.find() != "" }

// open opens what T3 Code keeps, only to read.
func (t *T3) open() (*sql.DB, error) {
	file := filepath.Join(home(), "userdata", "statev2.sqlite")
	if _, err := os.Stat(file); err != nil {
		return nil, errors.New("T3 Code has no projects on this computer yet")
	}
	u := url.URL{Scheme: "file", Opaque: (&url.URL{Path: filepath.ToSlash(file)}).EscapedPath(), RawQuery: "mode=ro&_pragma=busy_timeout(300)"}
	return sql.Open("sqlite", u.String())
}

// asked reads what a thread wants to know, with the options, and what it wants permission for.
// The command only says that there is a question. Without this the last text of the agent is read out.
func (t *T3) asked(ctx context.Context, thread string, ids []string) (questions []Question, wants string) {
	db, err := t.open()
	if err != nil {
		return nil, ""
	}
	defer func() { _ = db.Close() }()
	rows, err := db.QueryContext(ctx, `SELECT payload_json FROM orchestration_v2_projection_turn_items
		WHERE thread_id = ? AND type IN ('user_input_request', 'approval_request') ORDER BY ordinal DESC LIMIT 20`, thread)
	if err != nil {
		return nil, ""
	}
	defer func() { _ = rows.Close() }()
	found := map[string][]Question{}
	for rows.Next() {
		var raw []byte
		var item struct {
			Type      string `json:"type"`
			Status    string `json:"status"`
			RequestID string `json:"requestId"`
			Prompt    string `json:"prompt"`
			Questions []struct {
				Question string `json:"question"`
				Options  []struct {
					Label       string `json:"label"`
					Description string `json:"description"`
				} `json:"options"`
				Multi  bool  `json:"multiSelect"`
				Custom *bool `json:"allowCustomAnswer"`
			} `json:"questions"`
		}
		if rows.Scan(&raw) != nil || json.Unmarshal(raw, &item) != nil {
			continue
		}
		if item.Type == "approval_request" {
			if wants == "" && item.Status != "completed" {
				wants = item.Prompt
			}
			continue
		}
		for _, q := range item.Questions {
			own := Question{Text: q.Question, Many: q.Multi, Strict: q.Custom != nil && !*q.Custom}
			for _, o := range q.Options {
				own.Options = append(own.Options, Option{Label: o.Label, About: o.Description})
			}
			found[item.RequestID] = append(found[item.RequestID], own)
		}
	}
	if rows.Err() != nil {
		return nil, wants
	}
	for _, id := range ids {
		if len(found[id]) == 0 {
			return nil, wants
		}
		questions = append(questions, found[id]...)
	}
	return questions, wants
}

// Projects reads the list that T3 Code keeps, and changes nothing. There is no command for it.
func (t *T3) Projects(ctx context.Context) ([]Project, error) {
	db, err := t.open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	rows, err := db.QueryContext(ctx, `SELECT project_id, title FROM projection_projects
		WHERE deleted_at IS NULL AND archived_at IS NULL ORDER BY updated_at DESC LIMIT 200`)
	if err != nil {
		return nil, errors.New("this version of T3 Code keeps its projects in another way")
	}
	defer func() { _ = rows.Close() }()
	out := []Project{}
	for rows.Next() {
		var p Project
		if err = rows.Scan(&p.ID, &p.Title); err != nil {
			return nil, err
		}
		if idShape.MatchString(p.ID) {
			out = append(out, p)
		}
	}
	return out, rows.Err()
}

// ThreadTitle is what a thread is called, or empty when there is no such thread that can be used.
func (t *T3) ThreadTitle(ctx context.Context, thread string) (string, error) {
	db, err := t.open()
	if err != nil {
		return "", err
	}
	defer func() { _ = db.Close() }()
	var title string
	err = db.QueryRowContext(ctx, `SELECT COALESCE(NULLIF(title, ''), 'Untitled') FROM orchestration_v2_projection_threads
		WHERE thread_id = ? AND deleted_at IS NULL AND archived_at IS NULL`, thread).Scan(&title)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", errors.New("this version of T3 Code keeps its threads in another way")
	}
	return title, nil
}

// run starts the command with the text on its input, so no shell ever sees a word of it.
func (t *T3) run(ctx context.Context, input string, out any, args ...string) error {
	exe := t.find()
	if exe == "" {
		return errors.New("T3 Code is not installed on this computer")
	}
	ctx, cancel := context.WithTimeout(ctx, cliTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, append([]string{"thread"}, args...)...)
	hide(cmd)
	cmd.WaitDelay = 2 * time.Second
	var stdout, stderr bytes.Buffer
	cmd.Stdin, cmd.Stdout, cmd.Stderr = strings.NewReader(input), &stdout, &stderr
	err := cmd.Run()
	if err == nil {
		// Something may be printed around the answer.
		raw := stdout.Bytes()
		if i := bytes.IndexByte(raw, '{'); i > 0 {
			raw = raw[i:]
		}
		if json.NewDecoder(bytes.NewReader(raw)).Decode(out) != nil {
			return errors.New("T3 Code gave an answer that Atrium does not know")
		}
		return nil
	}
	if ctx.Err() != nil {
		return errors.New("T3 Code did not answer")
	}
	lines := strings.Split(strings.TrimSpace(stderr.String()), "\n")
	if last := strings.TrimSpace(lines[len(lines)-1]); last != "" && len(last) <= 300 {
		return errors.New(last)
	}
	return errors.New("T3 Code could not do this")
}

func (t *T3) Start(ctx context.Context, project, prompt string) (string, string, error) {
	if !idShape.MatchString(project) {
		return "", "", errors.New("there is no such project")
	}
	var out struct {
		ThreadID string `json:"threadId"`
		RunID    string `json:"runId"`
	}
	if err := t.run(ctx, prompt, &out, "start", project, "-", "--json"); err != nil {
		return "", "", err
	}
	if !idShape.MatchString(out.ThreadID) {
		return "", "", errors.New("T3 Code gave an answer that Atrium does not know")
	}
	return out.ThreadID, out.RunID, nil
}

func (t *T3) Send(ctx context.Context, thread, prompt string) (string, error) {
	if !idShape.MatchString(thread) {
		return "", errors.New("there is no such thread")
	}
	var out struct {
		RunID string `json:"runId"`
	}
	err := t.run(ctx, prompt, &out, "send", thread, "-", "--json")
	return out.RunID, err
}

func (t *T3) Look(ctx context.Context, thread string) (Look, error) {
	if !idShape.MatchString(thread) {
		return Look{}, errors.New("there is no such thread")
	}
	var out struct {
		Thread struct {
			Status      string            `json:"status"`
			LatestRunID string            `json:"latestRunId"`
			Pending     int               `json:"pendingRequestCount"`
			Questions   []string          `json:"pendingQuestionRequestIds"`
			Background  []json.RawMessage `json:"pendingBackgroundTasks"`
		} `json:"thread"`
		Messages []struct {
			Role  string `json:"role"`
			RunID string `json:"runId"`
			Text  string `json:"text"`
		} `json:"messages"`
		Error string `json:"error"`
	}
	if err := t.run(ctx, "", &out, "show", thread, "--json"); err != nil {
		return Look{}, err
	}
	l := Look{
		Status: out.Thread.Status, Run: out.Thread.LatestRunID, Busy: len(out.Thread.Background) > 0, Error: out.Error, Texts: map[string]string{},
		Asks: len(out.Thread.Questions) > 0, Permission: out.Thread.Pending > len(out.Thread.Questions),
	}
	if out.Thread.Pending > 0 {
		l.Request = strings.Join(out.Thread.Questions, " ")
		l.Questions, l.Wants = t.asked(ctx, thread, out.Thread.Questions)
	}
	for _, m := range out.Messages {
		if m.Role == "assistant" && strings.TrimSpace(m.Text) != "" {
			l.Texts[m.RunID], l.Last = m.Text, m.Text
		}
	}
	return l, nil
}
