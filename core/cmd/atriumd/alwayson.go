package main

import (
	"bufio"
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/confine"
	"github.com/IAMichan/atrium/core/internal/egress"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
)

// An always-on Atrium runs on a server without a screen. The networks are connected there, and
// the app and the browser show its chats through the sync server (docs/always-on.md). It opens
// no port. Everything that is done at the server itself is one of these commands.
var alwaysOnCommands = map[string]func(context.Context, options, console) error{
	"login": login,
	"serve": func(_ context.Context, o options, _ console) error { return run(o) },
	"erase": erase,
	"cloud": runCloud,
}

const (
	defaultServer = "https://atrium-sync.infaris.app"
	defaultName   = "Always-on Atrium"
	// ownerFile names the account the data belongs to. It also marks a folder as one of an
	// always-on Atrium, so that erase never touches another folder.
	ownerFile = "always-on.account"
	lockFile  = "always-on.lock"
)

// console is where the person at the server reads and types.
type console struct {
	in           *bufio.Reader
	out          io.Writer
	server, name string
}

func (c console) say(format string, a ...any) { _, _ = fmt.Fprintf(c.out, format+"\n", a...) }

func (c console) ask(question string) (string, error) {
	_, _ = fmt.Fprint(c.out, question+" ")
	line, err := c.in.ReadString('\n')
	if line = strings.TrimSpace(line); line == "" && err != nil {
		return "", errors.New("this asks questions: run it in a terminal (with Docker: docker compose run --rm)")
	}
	return line, nil
}

func runAlwaysOn(name string, args []string) error {
	c := console{in: bufio.NewReader(os.Stdin), out: os.Stdout}
	o := options{alwaysOn: true, addr: "127.0.0.1:0"}
	f := flag.NewFlagSet("atriumd "+name, flag.ExitOnError)
	f.StringVar(&o.dataDir, "data-dir", os.Getenv("ATRIUM_DATA"), "where to keep all data (or ATRIUM_DATA)")
	f.StringVar(&o.logLevel, "log-level", "info", "trace, debug, info, warn or error")
	if name == "login" {
		f.StringVar(&c.server, "server", defaultServer, "the sync server of your Atrium account")
		f.StringVar(&c.name, "name", defaultName, "what this Atrium is called in the app")
	}
	check, sealed, confined := new(bool), false, false
	switch name {
	case "serve":
		f.BoolVar(&o.withParent, "with-parent", false, "exit when stdin closes (used by atriumd cloud)")
		f.BoolVar(&sealed, "sealed", false, "the first line of stdin is the key of the folder (used by atriumd cloud)")
		f.BoolVar(&confined, "confined", false, "it is kept to its folder already (used by atriumd itself)")
	case "erase":
		f.BoolVar(&sealed, "sealed", false, "the first line of stdin is the key of the folder (used by atriumd cloud)")
		f.BoolVar(&confined, "confined", false, "it is kept to its folder already (used by atriumd itself)")
	case "cloud":
		check = f.Bool("healthcheck", false, "ask a running service if it is healthy and exit (for container health checks)")
	}
	_ = f.Parse(args) // ExitOnError
	if *check {
		return checkCloud()
	}
	if f.NArg() > 0 {
		return fmt.Errorf("unexpected %q", f.Arg(0))
	}
	if o.dataDir == "" {
		return errors.New("say where the data is with -data-dir or ATRIUM_DATA")
	}
	if err := os.MkdirAll(o.dataDir, 0o700); err != nil {
		return err
	}
	if sealed || name == "cloud" { // before there is a key in the memory
		if err := confine.Private(); err != nil {
			return fmt.Errorf("hide the memory from other programs: %w", err)
		}
	}
	if sealed {
		if !confined && confine.Folders() {
			return fmt.Errorf("keep it to its folder: %w", confine.Again(o.dataDir, append([]string{name, "-confined"}, args...)))
		}
		egress.Guard(os.Getenv(cloudSync))
	}
	if err := keyFromEnv(); err != nil {
		return err
	}
	unlock, err := lock(o.dataDir)
	if err != nil {
		return err
	}
	defer unlock()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if sealed {
		if o.vault, err = readKey(c.in); err != nil {
			return err
		}
		if err = sealFolder(ctx, o.dataDir, o.vault); err != nil {
			return fmt.Errorf("seal the folder: %w", err)
		}
		// Connectors convert some files in the temporary folder of the system. This one is emptied at
		// every start.
		tmp := filepath.Join(o.dataDir, "media", "tmp")
		for _, name := range []string{"TMPDIR", "TMP", "TEMP"} {
			if err = os.Setenv(name, tmp); err != nil {
				return err
			}
		}
	}
	return alwaysOnCommands[name](ctx, o, c)
}

// lock makes sure that one program uses the folder. The operating system lets go of it when the
// program ends, however that happens.
func lock(dir string) (func(), error) {
	d, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, lockFile)))
	if err != nil {
		return nil, err
	}
	d.SetMaxOpenConns(1)
	if _, err = d.Exec("BEGIN EXCLUSIVE"); err != nil {
		_ = d.Close()
		return nil, fmt.Errorf("the folder is in use by another atriumd, or cannot be written: %w", err)
	}
	return func() { _ = d.Close() }, nil
}

func owner(l *sync.WebLogin) string { return l.UserID + " " + l.Server }

// checkOwner keeps the chats of one account out of the hands of another one.
func checkOwner(dir string, l *sync.WebLogin) error {
	raw, err := os.ReadFile(filepath.Join(dir, ownerFile)) // #nosec G304 -- the data folder
	if errors.Is(err, os.ErrNotExist) {
		return errors.New("this is not the folder of an always-on Atrium. Run atriumd login first")
	}
	if err == nil && strings.TrimSpace(string(raw)) != owner(l) {
		err = errors.New("the data here belongs to another Atrium account. Sign in to that one, or run atriumd erase first")
	}
	return err
}

var (
	errSignedOut = errors.New("this Atrium was signed out of the account, so the networks are not connected. Run atriumd login to go on, or atriumd erase to remove everything")
	errNoLogin   = errors.New("nobody is signed in yet. Run atriumd login first")
)

func signedOut(e *sync.Engine) bool {
	s := e.Status(context.Background()).State
	return s == sync.StateNeedsLogin || s == sync.StateNeedsKey || s == sync.StateSignedOut
}

// checkSignedIn is run before the networks connect. Without the sync server it goes on: then
// nobody can say that the account does not want this server any more.
func checkSignedIn(ctx context.Context, e *sync.Engine, dir string) error {
	l := e.WebLogin()
	if l == nil && e.Status(ctx).Locked {
		return sync.ErrLocked // not signed out: with the right key it goes on
	}
	if l == nil {
		return errNoLogin
	}
	if err := checkOwner(dir, l); err != nil {
		return err
	}
	cctx, stop := context.WithTimeout(ctx, 30*time.Second)
	defer stop()
	_ = e.SyncNow(cctx) // the state says how it went
	if signedOut(e) {
		return errSignedOut
	}
	return e.SetWebAccess(true)
}

// watchSignedIn stops the server once the account signed it out or got a new key: nobody can
// reach it any more, so it should not go on reading along on the networks either.
func watchSignedIn(ctx context.Context, e *sync.Engine, stop context.CancelCauseFunc) {
	t := time.NewTicker(2 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if signedOut(e) {
				stop(errSignedOut)
				return
			}
		}
	}
}

func openStore(ctx context.Context, dir string, v *atrest.Vault) (*store.Store, *events.Hub, error) {
	hub := events.NewHub()
	st, err := store.OpenSealed(ctx, filepath.Join(dir, "atrium.db"), hub, v)
	if err != nil {
		return nil, nil, fmt.Errorf("open database: %w", err)
	}
	return st, hub, nil
}

// login adds this server to the account. A computer that is signed in has to approve it, so the
// password and the recovery key are never typed on the server.
func login(ctx context.Context, o options, c console) error {
	st, hub, err := openStore(ctx, o.dataDir, nil)
	if err != nil {
		return err
	}
	defer func() { _ = st.Close() }()
	e, err := openSync(o.dataDir, c.name, zerolog.Nop(), st, hub, nil, nil)
	if err != nil {
		return err
	}
	defer func() { _ = e.Close() }()

	old := e.WebLogin()
	if old != nil {
		_ = e.SyncNow(ctx)
		if s := e.Status(ctx); !signedOut(e) {
			c.say("Already signed in as %s. Start it with: atriumd serve", s.User)
			return checkOwner(o.dataDir, old)
		}
	}
	m, err := e.Method(ctx, c.server)
	if err != nil {
		return err
	}
	c.say("This adds the server to your Atrium account on %s.", m.Server)
	c.say("Your chats will be stored here, and whoever manages this server can read them.\n")
	user := ""
	if m.Method == "infaris" {
		if err = confirmEmail(ctx, e, c, m.Server); err != nil {
			return err
		}
	} else if user, err = c.ask("Account name:"); err != nil {
		return err
	}
	if err = e.PairStart(ctx, m.Server, user, defaultName); err != nil {
		return err
	}
	c.say("\nOpen Atrium on your computer, go to Settings, Account and sync, and approve the request there.")
	if err = waitApproved(ctx, e, c); err != nil {
		return err
	}
	l := e.WebLogin()
	file := filepath.Join(o.dataDir, ownerFile)
	if _, err = os.Stat(file); errors.Is(err, os.ErrNotExist) {
		err = os.WriteFile(file, []byte(owner(l)+"\n"), 0o600)
	} else if err = checkOwner(o.dataDir, l); err != nil {
		_ = e.SignOut(ctx)
	}
	if err != nil {
		return err
	}
	if old != nil && old.Token != l.Token {
		sync.EndSession(ctx, old)
	}
	c.say("Signed in. Start it with: atriumd serve")
	return nil
}

func confirmEmail(ctx context.Context, e *sync.Engine, c console, server string) error {
	email, err := c.ask("Email address of your account:")
	if err != nil {
		return err
	}
	if _, err = e.EmailStart(ctx, server, email); err != nil {
		return err
	}
	for try := 0; ; try++ {
		code, err := c.ask("Code from the email:")
		if err != nil {
			return err
		}
		exists, err := e.EmailVerify(ctx, code)
		if err == nil && !exists {
			return errors.New("there is no Atrium account for this address yet. Make one in the app on your computer first")
		}
		if err == nil || try == 2 {
			return err
		}
		c.say("%s", err)
	}
}

// pairPoll is how often is asked whether the computer approved.
var pairPoll = 1500 * time.Millisecond

func waitApproved(ctx context.Context, e *sync.Engine, c console) error {
	shown, fails := false, 0
	for {
		st, err := e.PairStatus(ctx)
		switch {
		case err != nil:
			if fails++; fails > 10 {
				return err
			}
		case st.State == "compare" && !shown:
			shown = true
			c.say("\n    %s\n\nType this code on your computer. Does it ask for one that you did not start? Press Deny there.", st.Code)
		case st.State == "confirm":
			// Only the person can see that it was their own computer that said yes.
			typed, err := c.ask("\nDid your computer say that the code is right? Type yes to go on:")
			yes := err == nil && strings.EqualFold(typed, "yes")
			if failed := e.PairConfirm(ctx, yes); yes {
				return failed
			}
			return errors.Join(errors.New("nothing was signed in. Run this again to ask once more"), err)
		case st.State == "denied":
			return errors.New("the request was denied or ran out. Run this again to ask once more")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(pairPoll):
		}
	}
}

// erase signs out of every network and of the account, and removes all data.
func erase(ctx context.Context, o options, c console) error {
	if _, err := os.Stat(filepath.Join(o.dataDir, ownerFile)); err != nil {
		return errors.New("this is not the folder of an always-on Atrium, so nothing was removed")
	}
	c.say("This signs out of every network that is connected here and removes all chats from this server.")
	c.say("What is on the networks themselves and on your computers stays.")
	if typed, err := c.ask("Type erase to go on:"); err != nil || typed != "erase" {
		return errors.Join(errors.New("nothing was removed"), err)
	}
	if err := signOutEverywhere(ctx, o.dataDir, o.vault, c); err != nil {
		return fmt.Errorf("nothing was removed: %w", err)
	}
	entries, err := os.ReadDir(o.dataDir)
	if err != nil {
		return err
	}
	for _, f := range entries {
		// The mark goes last, so that erasing can be done again when it stopped half way.
		if n := f.Name(); n != ownerFile && !strings.HasPrefix(n, lockFile) {
			err = errors.Join(err, os.RemoveAll(filepath.Join(o.dataDir, n)))
		}
	}
	if err == nil {
		err = os.Remove(filepath.Join(o.dataDir, ownerFile))
	}
	if err == nil {
		c.say("Everything was removed.")
	}
	return err
}

// connectedAccounts gives the networks a moment to connect: one that is not connected cannot be
// told that this device is gone.
func connectedAccounts(ctx context.Context, st *store.Store) ([]*model.Account, error) {
	for end := time.Now().Add(20 * time.Second); ; {
		all, err := st.ListAccounts(ctx)
		if err != nil || len(all) == 0 {
			return all, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(time.Second):
		}
		if all, err = st.ListAccounts(ctx); err != nil {
			return nil, err
		}
		waiting := slices.ContainsFunc(all, func(a *model.Account) bool {
			return a.State == model.StateConnecting || a.State == model.StateTransientDisconnect || a.State == model.StateUnknown
		})
		if !waiting || time.Now().After(end) {
			return all, nil
		}
	}
}

// signOutCalendars takes back the sign-ins of calendars. One that stays behind is no reason to keep the
// data here.
func signOutCalendars(ctx context.Context, dir string, v *atrest.Vault, hub *events.Hub, c console) {
	s, err := calendar.Open(ctx, calendar.Options{Log: zerolog.Nop(), Hub: hub, Dir: dir, Server: true, Vault: v})
	if err == nil {
		err = errors.Join(s.SignOutAll(ctx), s.Close())
	}
	if err != nil {
		c.say("Could not sign out of the calendars (%s).", err)
	}
}

func signOutEverywhere(ctx context.Context, dir string, v *atrest.Vault, c console) error {
	log := zerolog.Nop()
	st, hub, err := openStore(ctx, dir, v)
	if err != nil {
		return err
	}
	defer func() { _ = st.Close() }()
	md, err := media.NewSealed(filepath.Join(dir, "media"), v)
	if err != nil {
		return err
	}
	mgr := bridges.NewManager(log, st, md, dir)
	mgr.Vault = v
	if err = mgr.Start(ctx); err != nil {
		return err
	}
	defer mgr.Stop()
	mgr.Networks() // waits until all of them started
	accounts, err := connectedAccounts(ctx, st)
	if err != nil {
		return err
	}
	for _, a := range accounts {
		if a.State != model.StateConnected && a.State != model.StateBackfilling {
			c.say("%s was not connected, so it may still list this device. Check that in the app of the network itself.", a.Network)
		}
		actx, stop := context.WithTimeout(ctx, 30*time.Second)
		err = mgr.Logout(actx, a.ID)
		stop()
		if err != nil {
			c.say("Could not sign out of %s (%s). Remove this device in the app of the network itself.", a.Network, err)
		}
	}
	signOutCalendars(ctx, dir, v, hub, c)
	e, err := openSync(dir, "", log, st, hub, nil, v)
	if err != nil {
		return err
	}
	defer func() { _ = e.Close() }()
	return e.SignOut(ctx)
}
