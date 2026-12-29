package mail

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"time"
)

// The core cannot see the page of a web mailbox; the app can. A job is one thing to do there. The
// core publishes it as "mail.job", the app does it in the page and gives the answer back.
const (
	JobList    = "list"    // the messages in the list of the page
	JobSearch  = "search"  // the same, after a search
	JobRecent  = "recent"  // the start of the inbox, each part of it on its own
	JobFolders = "folders" // all folders, also those inside others
	JobRead    = "read"    // the text of one message, or with Whole of its conversation
	JobSend    = "send"    // fill in a mail and send it
	JobDraft   = "draft"   // fill in a mail and leave it with the drafts
	JobArchive = "archive" // and the rest change one message, or several with Keys
	JobTrash   = "trash"
	JobUnread  = "unread"
	JobSeen    = "seen"
	JobStar    = "star" // the flag of Outlook
	JobUnstar  = "unstar"
	JobMove    = "move" // to the folder To, or to the inbox or junk with Folder

	JobWarm = "warm" // opens the page out of sight, because somebody is writing a mail

	JobPictures = "pictures" // those inside one message
	JobFile     = "file"     // one file of a message, by its Name
)

const (
	jobWait   = 60 * time.Second
	quietWait = 3 * time.Minute
	filesWait = 4 * time.Minute // the page sends each file to its server first
	sendWait  = 3 * time.Minute // it tries again when a slow page does not take the mail
	takeWait  = 30 * time.Second
)

// ErrNotTaken is for a mail that no app began to send. Later none will: see Take.
var ErrNotTaken = errors.New("no window of Atrium could send this from the page of the mailbox, so nothing was sent; open Atrium on your computer and try again")

// ErrNoApp is for when nobody picks up a job.
var ErrNoApp = errors.New("the page of this mailbox did not answer; open the mailbox in Atrium and check that you are signed in")

// Job is something for the app to do in the page of a web mailbox.
type Job struct {
	ID        string `json:"id"`
	MailboxID string `json:"mailbox_id"`
	Action    string `json:"action"`
	Text      string `json:"text,omitempty"` // what to search for
	To        string `json:"to,omitempty"`   // the whole key of a folder
	Name      string `json:"name,omitempty"` // of a file
	Key       string `json:"key,omitempty"`  // which message, from an earlier list
	// Only the pictures in the open message need to be ready.
	CIDs []string `json:"cids,omitempty"`
	// Keys are several messages of this mailbox to change at once, instead of Key.
	Keys []JobKey `json:"keys,omitempty"`
	// Whole asks for all messages of the conversation, with who wrote them and their HTML.
	Whole    bool   `json:"whole,omitempty"`
	Limit    int    `json:"limit,omitempty"`  // how many messages
	Folder   string `json:"folder,omitempty"` // the role of the folder to look in; a search without it goes through all
	Near     *Near  `json:"near,omitempty"`   // where the message of Key was seen
	Path     string `json:"path,omitempty"`   // a folder by its key or its name, instead of Folder
	ReplyAll bool   `json:"reply_all,omitempty"`
	// Quiet is for work that nobody waits for. It stops when somebody needs a page.
	Quiet bool `json:"quiet,omitempty"`
	// Check asks for the top of a folder and whether it is complete, while a person waits.
	Check bool      `json:"check,omitempty"`
	Mail  *Outgoing `json:"mail,omitempty"` // with a Key it answers that message
	// Forward sends the message of Key on instead of answering it. With are the names of its files,
	// which the page takes along by itself.
	Forward bool     `json:"forward,omitempty"`
	With    []string `json:"with,omitempty"`
	// Body is the text of Mail with its formatting, as Formatted is that of the signature.
	Body         []any        `json:"body,omitempty"`
	BodyPictures []JobPicture `json:"body_pictures,omitempty"`
	// Signature goes under a mail when the page puts none there by itself.
	Signature string   `json:"signature,omitempty"`
	Picture   *Picture `json:"picture,omitempty"` // of the signature
	// Formatted is the same signature with its formatting, see Signature.Nodes, and Pictures what is
	// in there.
	Formatted []any        `json:"formatted,omitempty"`
	Pictures  []JobPicture `json:"pictures,omitempty"`
	// OwnSign says that the mail has to go out with this signature, or without one, whatever the page
	// puts under it. With KeepSign the one of the page may stay when it says the same.
	OwnSign  bool `json:"own_sign,omitempty"`
	KeepSign bool `json:"keep_sign,omitempty"`
	// Told is WebTold from before a change, for WebDone.
	Told int `json:"-"`
}

// JobKey is one of several messages.
type JobKey struct {
	Key  string `json:"key"`
	Near *Near  `json:"near,omitempty"`
}

// Near tells where a message was seen. A page has no address for a message outside the inbox, so to
// open it again the app looks there once more.
type Near struct {
	Text    string `json:"text,omitempty"` // the search that found it
	Folder  string `json:"folder,omitempty"`
	Path    string `json:"path,omitempty"`
	Subject string `json:"subject,omitempty"`
	// Tab is the part of the inbox that it is in, "focused" or "other", when there are two.
	Tab string `json:"tab,omitempty"`
}

type answer struct {
	data json.RawMessage
	err  error
}

// Jobs holds the ones that wait for an answer.
type Jobs struct {
	publish func(Job)
	started time.Time
	mu      sync.Mutex
	open    map[string]chan answer
	taken   map[string]chan struct{} // of mail that waits to be sent; closed once an app has begun
	files   map[string][]OutputFile  // of the open ones
}

func newJobs(publish func(Job)) *Jobs {
	return &Jobs{publish: publish, started: time.Now(), open: map[string]chan answer{}, taken: map[string]chan struct{}{}, files: map[string][]OutputFile{}}
}

// Run gives a job to the app and waits for what comes back.
func (q *Jobs) Run(ctx context.Context, j Job) (json.RawMessage, error) {
	if !reaches(ctx, j.MailboxID) {
		return nil, ErrNotFound
	}
	j.ID = newID("j")
	ch := make(chan answer, 1)
	q.mu.Lock()
	q.open[j.ID] = ch
	wait := jobWait
	var took chan struct{}
	if j.Action == JobSend {
		wait = sendWait
		took = make(chan struct{})
		q.taken[j.ID] = took
	}
	if j.Quiet {
		wait = quietWait
	}
	if j.Mail != nil && len(j.Mail.Files)+len(j.With) > 0 {
		wait = filesWait
	}
	if j.Mail != nil && len(j.Mail.Files) > 0 {
		// An event only names them: the app gets each one with File.
		q.files[j.ID] = j.Mail.Files
		out := *j.Mail
		out.Files = make([]OutputFile, len(j.Mail.Files))
		for i, f := range j.Mail.Files {
			out.Files[i] = OutputFile{Name: f.Name, Type: f.Type}
		}
		j.Mail = &out
	}
	q.mu.Unlock()
	defer func() {
		q.mu.Lock()
		delete(q.open, j.ID)
		delete(q.taken, j.ID)
		delete(q.files, j.ID)
		q.mu.Unlock()
	}()
	q.publish(j)
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	// At startup the CLI can ask before the window subscribes. Repeat only list events.
	// The window recognises the same ID and runs the job once, even on a slow page.
	var delays []time.Duration
	if !j.Quiet && (j.Action == JobList || j.Action == JobRecent) && time.Since(q.started) < 30*time.Second {
		delays = []time.Duration{time.Second, 3 * time.Second, 9 * time.Second}
	}
	var untaken <-chan time.Time
	if took != nil {
		untaken = time.After(takeWait)
	}
	for {
		var retry <-chan time.Time
		if len(delays) > 0 {
			retry = time.After(delays[0])
			delays = delays[1:]
		}
		select {
		case a := <-ch:
			return a.data, a.err
		case <-took:
			took, untaken = nil, nil
		case <-untaken:
			if q.giveUp(j.ID) {
				return nil, ErrNotTaken
			}
			untaken = nil
		case <-ctx.Done():
			if j.Action == JobSend {
				if q.giveUp(j.ID) {
					return nil, ErrNotTaken
				}
				// It may have pressed Send and never got to say so.
				return nil, &doubt{ErrNoApp.Error() + ". Look in your sent mail before you try again"}
			}
			return nil, ErrNoApp
		case <-retry:
			if ctx.Err() == nil {
				q.publish(j)
			}
		}
	}
}

// Take says that an app begins to send the mail of a job. When it is not found the core has given up
// on it and said that nothing was sent, so then it must not go out any more.
func (q *Jobs) Take(id string) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	took := q.taken[id]
	if took == nil {
		return ErrNotFound
	}
	delete(q.taken, id) // one app only
	close(took)
	return nil
}

// giveUp closes a mail that no app has taken. False when one just did.
func (q *Jobs) giveUp(id string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.taken[id] == nil {
		return false
	}
	delete(q.taken, id)
	return true
}

// Warm asks the app to open the page of a mailbox out of sight. Nobody waits for it.
func (q *Jobs) Warm(mailboxID string) {
	q.publish(Job{ID: newID("j"), MailboxID: mailboxID, Action: JobWarm})
}

// File gives a file that goes along with the mail of a job, while that is not done.
func (q *Jobs) File(id string, n int) (OutputFile, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if list := q.files[id]; n >= 0 && n < len(list) {
		return list[n], nil
	}
	return OutputFile{}, ErrNotFound
}

// Finish passes on the answer of the app. A job that nobody waits for any more is not found.
// With maybeSent the app pressed Send and did not see what came of it.
func (q *Jobs) Finish(id string, data json.RawMessage, problem string, maybeSent bool) error {
	q.mu.Lock()
	ch := q.open[id]
	delete(q.open, id)
	q.mu.Unlock()
	if ch == nil {
		return ErrNotFound
	}
	a := answer{data: data}
	if problem != "" {
		a.err = &Invalid{clip(oneLine(problem), 300)}
		if maybeSent {
			a.err = &doubt{clip(oneLine(problem), 300)}
		}
	}
	ch <- a
	return nil
}
