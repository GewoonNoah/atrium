// Package agent lets an AI agent on this computer use Atrium, as far as the person allows.
//
// It has three parts: access (an own key and a level, written to a file while the person allows
// it), requests (things an agent asks for and the person answers in the app) and the tools, which
// agents reach over MCP (`atriumd mcp`) or as commands (`atriumd cli`).
package agent

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	accessFile        = "access.json"
	mailLevelFile     = "mail-level"
	calendarLevelFile = "calendar-level"

	mailOnlyFile     = "mail-only"
	calendarOnlyFile = "calendar-only"

	asAgentFile = "as-agent"
)

// How far agents may go with mail, and with the calendars. These are choices of their own beside Level.
// Managing mailboxes is part of access itself. For calendars, read is looking, ask waits for a yes
// before anything changes, and full changes without asking.
const (
	MailOff  = "off"  // no mail at all
	MailRead = "read" // list, search and read
	MailAsk  = "ask"  // also archive, mark and make drafts; sending waits for a yes in the app
	MailFull = "full" // also send without asking
)

// MailLevels are all of them, from little to much. The calendars have the same ones.
var MailLevels = []string{MailOff, MailRead, MailAsk, MailFull}

// Access is the switch for agents. It is on while its file exists. The key in the file is not the
// API token: it opens the agent routes only, and it is new after every start and every switch.
type Access struct {
	dir string
	exe string // the program for agents, copied to dir for them to start

	// Installed, when set, gets the program every time it is ready to be started.
	Installed func(program string)

	mu    sync.Mutex
	url   string
	token string
	level Level

	mail, calendar string

	// mailOnly and calendarOnly are the mailboxes and calendars that agents may reach. Nil is all of
	// them, also those that come later.
	mailOnly, calendarOnly []string

	// asAgent is whether agents may write as an agent, in every chat. Nil until the person chooses.
	asAgent *bool
}

type accessData struct {
	URL   string `json:"url"`
	Token string `json:"token"`
	Level Level  `json:"level"`
}

// NewAccess keeps its files in dir. core is the running core. Agents get the small program beside
// it (cmd/atrium-agent), or the core itself when that is not there: it knows the same commands.
func NewAccess(dir, core string) *Access {
	small := filepath.Join(filepath.Dir(core), smallProgram+filepath.Ext(core))
	if _, err := os.Stat(small); err == nil {
		core = small
	}
	// The choices are read once: a program that writes in this folder, such as an agent, does not get
	// more while Atrium runs.
	return &Access{
		dir: dir, exe: core, mail: levelIn(dir, mailLevelFile), calendar: levelIn(dir, calendarLevelFile),
		mailOnly: onlyIn(dir, mailOnlyFile), calendarOnly: onlyIn(dir, calendarOnlyFile),
		asAgent: asAgentIn(dir),
	}
}

// WarmUp starts the program once. The first start of a new program can take longer than an agent
// waits (30 seconds in Claude Code), because a virus scanner reads all of it first.
func WarmUp(program string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, program, "--version")
	hide(cmd)
	_ = cmd.Run()
}

// Start tells where the API listens, and opens it for agents again when that was on before.
func (a *Access) Start(url string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.url = url
	raw, err := os.ReadFile(filepath.Join(a.dir, accessFile))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	// A file without a level is from before there were levels: accounts was all there was.
	var before accessData
	if json.Unmarshal(raw, &before) != nil || !before.Level.Valid() {
		before.Level = LevelAccounts
	}
	return a.enable(before.Level)
}

// Set turns access for agents on at a level, or off. Turning it on without a level keeps the level
// it has, or starts with the accounts only.
func (a *Access) Set(on bool, level Level) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if on {
		if level == "" {
			level = LevelAccounts
			if a.token != "" {
				level = a.level
			}
		}
		if !level.Valid() {
			return errors.New("unknown level")
		}
		if a.token != "" && a.level == level {
			return nil
		}
		return a.enable(level)
	}
	a.token, a.level = "", ""
	if err := os.Remove(filepath.Join(a.dir, accessFile)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// levelIncludes says whether the level have allows what needs the other one.
func levelIncludes(have, need string) bool {
	return slices.Index(MailLevels, have) >= slices.Index(MailLevels, need)
}

// levelIn reads a choice from the folder with the access file.
func levelIn(dir, file string) string {
	raw, err := os.ReadFile(filepath.Join(dir, file)) // #nosec G304 -- one of the two names above
	if level := strings.TrimSpace(string(raw)); err == nil && slices.Contains(MailLevels, level) {
		return level
	}
	return MailOff
}

// MailLevel is what the person allows. Without a choice, and without access, it is nothing.
func (a *Access) MailLevel() string { return a.whileOn(&a.mail) }

// CalendarLevel is the same for the calendars.
func (a *Access) CalendarLevel() string { return a.whileOn(&a.calendar) }

func (a *Access) whileOn(choice *string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.token == "" {
		return MailOff
	}
	return *choice
}

// ChosenMailLevel is the choice, also while access is off.
func (a *Access) ChosenMailLevel() string { return a.chosen(&a.mail) }

// ChosenCalendarLevel is the same for the calendars.
func (a *Access) ChosenCalendarLevel() string { return a.chosen(&a.calendar) }

func (a *Access) chosen(choice *string) string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return *choice
}

// SetMailLevel stores the choice.
func (a *Access) SetMailLevel(level string) error { return a.choose(&a.mail, mailLevelFile, level) }

// SetCalendarLevel stores the choice for the calendars.
func (a *Access) SetCalendarLevel(level string) error {
	return a.choose(&a.calendar, calendarLevelFile, level)
}

func (a *Access) choose(choice *string, file, level string) error {
	if !slices.Contains(MailLevels, level) {
		return errors.New("unknown level")
	}
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if levelIncludes(*choice, level) {
		*choice = level // less counts right away, also when it cannot be written
	}
	if err := writeFile(filepath.Join(a.dir, file), []byte(level)); err != nil {
		return err
	}
	*choice = level
	return nil
}

// onlyIn reads which mailboxes or calendars the person chose. Without a file that is all of them. One
// that cannot be read is nothing, so that a broken file never gives an agent more.
func onlyIn(dir, file string) []string {
	raw, err := os.ReadFile(filepath.Join(dir, file)) // #nosec G304 -- one of the two names above
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	var ids []string
	if err != nil || json.Unmarshal(raw, &ids) != nil || ids == nil {
		return []string{}
	}
	return ids
}

// MailOnly is which mailboxes agents may reach: nil is all of them, an empty list none.
func (a *Access) MailOnly() []string { return a.only(&a.mailOnly) }

// CalendarOnly is the same for the calendars.
func (a *Access) CalendarOnly() []string { return a.only(&a.calendarOnly) }

func (a *Access) only(choice *[]string) []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return slices.Clone(*choice)
}

// SetMailOnly stores which mailboxes agents may reach, nil for all of them.
func (a *Access) SetMailOnly(ids []string) error { return a.chooseOnly(&a.mailOnly, mailOnlyFile, ids) }

// SetCalendarOnly stores the same for the calendars.
func (a *Access) SetCalendarOnly(ids []string) error {
	return a.chooseOnly(&a.calendarOnly, calendarOnlyFile, ids)
}

func (a *Access) chooseOnly(choice *[]string, file string, ids []string) error {
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	path := filepath.Join(a.dir, file)
	if ids == nil {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		*choice = nil
		return nil
	}
	ids = slices.Clone(ids)
	// What is taken away counts right away, also when it cannot be written.
	if *choice == nil {
		*choice = ids
	} else {
		*choice = slices.DeleteFunc(slices.Clone(*choice), func(id string) bool { return !slices.Contains(ids, id) })
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return err
	}
	if err = writeFile(path, raw); err != nil {
		return err
	}
	*choice = ids
	return nil
}

// asAgentIn reads whether agents may write as an agent. Without a file the person did not choose yet;
// one that cannot be read is no.
func asAgentIn(dir string) *bool {
	raw, err := os.ReadFile(filepath.Join(dir, asAgentFile)) // #nosec G304 -- a fixed name
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	on := err == nil && strings.TrimSpace(string(raw)) == "on"
	return &on
}

// AsAgent says whether agents may send messages with the mark of an agent, in every chat. Nil is that
// the person did not choose yet: then only the chats count where they turned it on before there was
// one switch for all of them (model.Chat.Agents).
func (a *Access) AsAgent() *bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.asAgent == nil {
		return nil
	}
	on := *a.asAgent
	return &on
}

// SetAsAgent stores the choice.
func (a *Access) SetAsAgent(on bool) error {
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	text := "on"
	if !on {
		text = "off"
		a.asAgent = &on // off counts right away, also when it cannot be written
	}
	if err := writeFile(filepath.Join(a.dir, asAgentFile), []byte(text)); err != nil {
		return err
	}
	a.asAgent = &on
	return nil
}

func (a *Access) enable(level Level) error {
	if a.url == "" {
		return errors.New("the API is not listening yet")
	}
	if err := os.MkdirAll(a.dir, 0o700); err != nil {
		return err
	}
	if err := a.installProgram(); err != nil {
		// An older copy still works: it only talks to the API.
		if _, statErr := os.Stat(a.Command()); statErr != nil {
			return err
		}
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return err
	}
	token := base64.RawURLEncoding.EncodeToString(b)
	raw, err := json.Marshal(accessData{URL: a.url, Token: token, Level: level})
	if err != nil {
		return err
	}
	if err = writeFile(filepath.Join(a.dir, accessFile), raw); err != nil {
		return err
	}
	a.token, a.level = token, level
	if a.Installed != nil {
		go a.Installed(a.Command())
	}
	return nil
}

func (a *Access) Enabled() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.token != ""
}

// Level is what agents may do now; empty while access is off.
func (a *Access) Level() Level {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.level
}

// Allows says whether token is the agent key. Always false while access is off.
func (a *Access) Allows(token string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.token != "" && subtle.ConstantTimeCompare([]byte(token), []byte(a.token)) == 1
}

// Command is the program an agent starts, with the argument "mcp" or "cli". The name is always that
// of the core, because it is in the settings of the agents.
func (a *Access) Command() string {
	name := "atriumd"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(a.dir, name)
}

// smallProgram is the name of cmd/atrium-agent, without .exe.
const smallProgram = "atrium-agent"

// signalLibrary is what the core on Windows needs beside it in a build with Signal (docs/signal.md).
// Without it the program does not even start.
const signalLibrary = "signal_ffi.dll"

// installProgram copies the program next to the access file. Agents start the copy, because the
// original can move (AppImage, portable) and a program in use would hold up an update on Windows.
func (a *Access) installProgram() error {
	library := filepath.Join(a.dir, signalLibrary)
	if strings.TrimSuffix(filepath.Base(a.exe), filepath.Ext(a.exe)) == smallProgram {
		if err := install(a.exe, a.Command()); err != nil {
			return err
		}
		// It needs no library, so the one of an earlier version can go.
		_ = os.Remove(library)
		removeOld(library)
		return nil
	}
	from := filepath.Join(filepath.Dir(a.exe), signalLibrary)
	if _, err := os.Stat(from); err == nil {
		if err = install(from, library); err != nil {
			return err
		}
	}
	return install(a.exe, a.Command())
}

// install puts a copy of a program or library at dst, unless it is there already.
func install(from, dst string) error {
	src, err := os.Stat(from)
	if err != nil {
		return err
	}
	removeOld(dst)
	if have, statErr := os.Stat(dst); statErr == nil && have.Size() == src.Size() && have.ModTime().Equal(src.ModTime()) {
		return nil
	}
	tmp := dst + ".new"
	if err = copyFile(from, tmp); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err = os.Chtimes(tmp, src.ModTime(), src.ModTime()); err != nil {
		return err
	}
	// Windows cannot replace a program that runs, but it can rename it. Earlier ones may still run
	// too, in long conversations, so each gets a name of its own.
	old := fmt.Sprintf("%s.%d.old", dst, time.Now().UnixNano())
	if err = os.Rename(dst, old); err != nil && !errors.Is(err, os.ErrNotExist) {
		_ = os.Remove(tmp)
		return err
	}
	if err = os.Rename(tmp, dst); err != nil {
		_ = os.Rename(old, dst)
		return err
	}
	_ = os.Remove(old) // fails while it still runs; removeOld gets it at a later start
	return nil
}

// removeOld removes the earlier copies of dst that no longer run.
func removeOld(dst string) {
	files, _ := os.ReadDir(filepath.Dir(dst))
	for _, f := range files {
		if strings.HasPrefix(f.Name(), filepath.Base(dst)+".") && strings.HasSuffix(f.Name(), ".old") {
			_ = os.Remove(filepath.Join(filepath.Dir(dst), f.Name()))
		}
	}
}

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(to, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o700)
	if err != nil {
		return err
	}
	if _, err = io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}

// writeFile replaces a file in one step, readable by this user only.
func writeFile(path string, raw []byte) error {
	tmp := path + ".new"
	_ = os.Remove(tmp) // so the mode below is the mode of a new file
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
