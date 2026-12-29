// Command atriumd is the Atrium core: it connects to chat networks, stores
// everything locally and serves the local API for the desktop app.
package main

import (
	"cmp"
	"context"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	gosync "sync"
	"syscall"
	"time"

	"github.com/rs/zerolog"

	"github.com/IAMichan/atrium/core/internal/agent"
	"github.com/IAMichan/atrium/core/internal/api"
	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/backup"
	"github.com/IAMichan/atrium/core/internal/bridges"
	"github.com/IAMichan/atrium/core/internal/calendar"
	"github.com/IAMichan/atrium/core/internal/demo"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/handsfree"
	"github.com/IAMichan/atrium/core/internal/kept"
	"github.com/IAMichan/atrium/core/internal/mail"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/move"
	"github.com/IAMichan/atrium/core/internal/push"
	"github.com/IAMichan/atrium/core/internal/schedule"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/sync"
	"github.com/IAMichan/atrium/core/internal/triggers"
	"github.com/IAMichan/atrium/core/internal/vault"
	"github.com/IAMichan/atrium/core/internal/version"
	"github.com/IAMichan/atrium/core/internal/webaccess"
)

type options struct {
	dataDir      string
	addr         string
	logLevel     string
	allowOrigins string
	demo         bool
	withParent   bool
	keyStdin     bool
	alwaysOn     bool          // atriumd serve
	vault        *atrest.Vault // of atriumd cloud: seals everything in the folder
}

// credentialsKey is the variable with the key that seals the sign-ins of a server on disk. It belongs
// in the secrets of the server, not next to the data.
const credentialsKey = "ATRIUM_CREDENTIALS_KEY" // #nosec G101 -- the name of a variable

// keyFromEnv takes the key of a server. A wrong one ends the program: going on without it would
// write the sign-ins down unsealed.
func keyFromEnv() error {
	text := os.Getenv(credentialsKey)
	if text == "" {
		return nil
	}
	key, err := sync.ParseFileKey(text)
	if err != nil {
		return fmt.Errorf("%s: %w", credentialsKey, err)
	}
	return sync.SetFileKey(key)
}

// keyFromApp reads the key that the desktop app keeps in the keyring. An empty line means that there
// is none now. The vault is for the sign-ins of the networks, with a key made of that one.
func keyFromApp(in io.Reader) (*atrest.Vault, error) {
	line := make([]byte, 0, 64)
	for b := make([]byte, 1); len(line) < 256; { // byte by byte: what follows is not ours
		if _, err := io.ReadFull(in, b); err != nil || b[0] == '\n' {
			break
		}
		line = append(line, b[0])
	}
	if len(line) == 0 {
		return nil, nil
	}
	key, err := sync.ParseFileKey(string(line))
	if err != nil {
		return nil, err
	}
	if err = sync.SetFileKey(key); err != nil {
		return nil, err
	}
	own, err := hkdf.Key(sha256.New, key, nil, "atrium-sign-ins/v1", atrest.KeySize)
	if err != nil {
		return nil, err
	}
	return atrest.New(own)
}

func main() {
	if len(os.Args) > 1 {
		if code, ok := agent.Main(os.Args[1], os.Args[2:]); ok {
			os.Exit(code)
		}
	}
	if t, ok := http.DefaultTransport.(*http.Transport); ok { // of every client that has none of its own
		dropDead(t, quietFor, answersIn)
	}
	if len(os.Args) > 1 && alwaysOnCommands[os.Args[1]] != nil {
		if err := runAlwaysOn(os.Args[1], os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, "atriumd "+os.Args[1]+":", err)
			if errors.Is(err, errSignedOut) || errors.Is(err, errNoLogin) {
				os.Exit(exitSignedOut)
			}
			os.Exit(1)
		}
		return
	}
	var o options
	flag.StringVar(&o.dataDir, "data-dir", "", "where to keep all data (default: the OS config directory)")
	flag.StringVar(&o.addr, "addr", "127.0.0.1:0", "loopback address to listen on")
	flag.StringVar(&o.logLevel, "log-level", "info", "trace, debug, info, warn or error")
	flag.StringVar(&o.allowOrigins, "allow-origin", "", "extra browser origins for development, comma separated")
	flag.BoolVar(&o.demo, "demo", false, "use fictional sample data and connect to nothing")
	flag.BoolVar(&o.withParent, "with-parent", false, "exit when stdin closes (used by the desktop app)")
	flag.BoolVar(&o.keyStdin, "key-stdin", false, "read the key that seals the sign-ins on disk from the first line of stdin (used by the desktop app)")
	showVersion := flag.Bool("version", false, "print the version and exit")
	flag.Parse()
	if *showVersion {
		fmt.Println("atriumd", version.Version)
		return
	}
	if err := run(o); err != nil {
		fmt.Fprintln(os.Stderr, "atriumd:", err)
		os.Exit(1)
	}
}

func run(o options) error {
	level, err := zerolog.ParseLevel(o.logLevel)
	if err != nil {
		return err
	}
	log := newLog(os.Stderr, level, time.TimeOnly)

	if o.dataDir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		o.dataDir = filepath.Join(base, "Atrium", "core")
	}
	if o.demo {
		// The demo never touches real data and starts fresh every time.
		if o.dataDir, err = os.MkdirTemp("", "atrium-demo-"); err != nil {
			return err
		}
		defer func() { _ = os.RemoveAll(o.dataDir) }()
	}
	if err = os.MkdirAll(o.dataDir, 0o700); err != nil {
		return err
	}
	if err = requireLoopback(o.addr); err != nil {
		return err
	}

	var signIns *atrest.Vault
	if o.keyStdin {
		if signIns, err = keyFromApp(os.Stdin); err != nil {
			log.Error().Err(err).Msg("The key for the sign-ins was not accepted")
		}
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	ctx, fail := context.WithCancelCause(ctx)
	defer fail(nil)
	if o.withParent {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}

	if o.demo {
		if err = demo.Preload(ctx, o.dataDir); err != nil {
			return err
		}
	}
	// A backup that was checked and accepted takes the place of the data, before anything opens it.
	if applied, err := backup.ApplyPending(o.dataDir, time.Now()); err != nil {
		return fmt.Errorf("restore the backup: %w", err)
	} else if applied {
		log.Info().Msg("A backup was restored")
	}
	hub := events.NewHub()
	st, err := store.OpenSealed(ctx, filepath.Join(o.dataDir, "atrium.db"), hub, o.vault)
	if err != nil {
		return fmt.Errorf("open database: %w", err)
	}
	defer func() { _ = st.Close() }()
	md, err := media.NewSealed(filepath.Join(o.dataDir, "media"), o.vault)
	if err != nil {
		return err
	}
	// Optional: the largest file kept (default 2 GiB) and the free disk space below which nothing
	// is downloaded by itself (default 2 GiB), both in megabytes.
	md.SetLimits(megabytes("ATRIUM_MAX_FILE_MB"), uint64(megabytes("ATRIUM_MIN_FREE_MB")))
	// Optional: the most that all files of this Atrium take together.
	md.SetRoom(megabytes("ATRIUM_MAX_MEDIA_MB"))

	// The key for what is kept of deleted messages. The data of the demo is gone afterwards.
	keys := vault.New(o.dataDir)
	switch {
	case o.demo:
		keys = vault.InMemory()
	case o.vault != nil:
		keys = vault.In(o.dataDir, o.vault)
	}
	kept.Start(ctx, log, st, md, keys)

	// Mail is an extra: when its database cannot open, the chats still work. An Atrium on a server
	// has none: mailboxes and their passwords stay on the computers of the person.
	var mails, syncedMail *mail.Service
	if !o.alwaysOn {
		if mails, err = mail.Open(ctx, mail.Options{Log: log, Hub: hub, Dir: o.dataDir, Demo: o.demo, Rich: o.demo, Logos: true}); err != nil {
			mails = nil
			log.Error().Err(err).Msg("Mail is not available")
		} else {
			defer func() { _ = mails.Close() }()
			if err = mails.Start(ctx); err != nil {
				log.Error().Err(err).Msg("Mail could not start")
			}
		}
	}
	if !o.demo {
		syncedMail = mails // made-up mailboxes never go into an account
	}

	// Calendars are an extra as well. Those on a server are only the ones that the person put there.
	client := func(ctx context.Context) (string, error) {
		if mails == nil {
			return mail.MicrosoftClientID, nil
		}
		app, err := mails.MicrosoftApp(ctx)
		return app.ClientID, err
	}
	calendars, err := calendar.Open(ctx, calendar.Options{Log: log, Hub: hub, Dir: o.dataDir, Demo: o.demo, MicrosoftClient: client, Server: o.alwaysOn, Vault: o.vault, Logos: true})
	if err != nil {
		calendars = nil
		log.Error().Err(err).Msg("The calendar is not available")
	} else {
		defer func() { _ = calendars.Close() }()
		if err = calendars.Start(ctx); err != nil {
			log.Error().Err(err).Msg("The calendar could not start")
		}
	}

	// Optional account and sync; it does nothing until the person signs in.
	syncer, err := openSync(o.dataDir, "", log, st, hub, syncedMail, o.vault)
	if err != nil {
		return err
	}
	defer func() { _ = syncer.Close() }()
	if o.alwaysOn {
		// Before any network connects: a server that was signed out may not go on.
		if err = checkSignedIn(ctx, syncer, o.dataDir); err != nil {
			return err
		}
	}

	// Notifications for browsers that asked for them. It sends nothing until one did.
	pusher := &push.Service{Log: log.With().Str("component", "push").Logger(), Store: st,
		On:     func() bool { return syncer.WebLogin() != nil && syncer.WebAccess() },
		MailOn: syncer.WebMail,
		Photo:  md.Read,
		Leave:  syncer.LeavePicture,
		Sessions: func(ctx context.Context) (ids []string, err error) {
			list, err := syncer.Devices(ctx)
			for _, d := range list {
				if !d.Current { // a browser that gives this name would never be signed out
					ids = append(ids, d.ID)
				}
			}
			return ids, err
		}}
	pusher.Start(ctx)
	st.OnIncoming, st.OnRead = pusher.Incoming, pusher.Read
	if mails != nil {
		pusher.Unread = mails.Unread
		mails.OnChange(pusher.MailChanged)
		mails.OnNew(func(box mail.Mailbox, single bool, list []mail.Message) {
			letters := make([]push.Letter, 0, len(list))
			for _, m := range list {
				letters = append(letters, push.Letter{ID: m.ID, From: cmp.Or(m.From.Name, m.From.Email), Subject: cmp.Or(m.Subject, m.Snippet), Unread: m.Unread})
			}
			name := box.Name
			if single {
				name = ""
			}
			pusher.Mail(box.ID, name, letters)
		})
	}

	if calendars != nil {
		pusher.Events = func(ctx context.Context, from, to time.Time) ([]push.Event, error) {
			list, err := calendars.Soon(ctx, from, to)
			out := make([]push.Event, len(list))
			for i, e := range list {
				out[i] = push.Event{ID: e.ID, Title: e.Title, Place: e.Place, Link: e.Link, Start: time.UnixMilli(e.Start)}
			}
			return out, err
		}
		go pusher.WatchEvents(ctx)
	}

	var backend api.Backend
	var moveOut *move.Sender
	var moveIn *move.Receiver
	source := &webaccess.Client{Log: log, Engine: syncer}
	if o.demo {
		if backend, err = demo.New(ctx, st, md); err != nil {
			return fmt.Errorf("seed demo: %w", err)
		}
	} else {
		bridges.OnServer = o.alwaysOn
		mgr := bridges.NewManager(log, st, md, o.dataDir)
		mgr.Vault = o.vault
		mgr.SignIns = signIns
		mgr.Private = syncer.ReadsPrivately
		mgr.ReadsOnAnswer = syncer.ReadsOnAnswer
		mgr.TellsStories = syncer.TellsStories
		if o.alwaysOn {
			moveIn = &move.Receiver{Log: log, Store: st, Media: md, Hub: hub, Nets: mgr, Dir: o.dataDir, Vault: o.vault, Context: ctx}
			err = moveIn.Recover(ctx)
		} else {
			moveOut = &move.Sender{Log: log, Store: st, Media: md, Nets: mgr, Line: webaccess.NewLine(source), Dir: o.dataDir, Foreign: syncer.Skip}
			err = moveOut.Prepare(ctx)
		}
		if err != nil {
			return fmt.Errorf("go on with moving accounts: %w", err)
		}
		// The networks stay connected until the calls are hung up, also when Atrium has to stop.
		online, offline := context.WithCancel(context.WithoutCancel(ctx))
		leave := gosync.OnceFunc(func() {
			mgr.HangUp()
			offline()
		})
		defer leave()
		context.AfterFunc(ctx, leave)
		if err = mgr.Start(online); err != nil {
			return err
		}
		defer func() {
			leave()
			mgr.Stop()
		}()
		if moveIn != nil {
			defer func() { stop(); moveIn.Close() }()
		}
		backend = mgr
	}
	backend.Calls().OnRing = pusher.Ringing

	sched := schedule.New(log, st, backend)
	sched.Skip = syncer.Skip
	syncer.Start(ctx)
	go sched.Run(ctx)

	token, err := newToken()
	if err != nil {
		return err
	}
	if o.alwaysOn {
		voice, err := handsfree.New(handsfree.Options{Log: log, Store: st, Media: md, Hub: hub, Cloud: true})
		if err != nil {
			return fmt.Errorf("open the hands-free settings: %w", err)
		}
		srv, err := api.New(api.Options{Log: log, Handsfree: voice, Store: st, Media: md, Hub: hub, Backend: backend, Scheduler: sched, Sync: syncer, Push: pusher, Calendar: calendars, Token: token, Demo: o.demo, AlwaysOn: true, MoveIn: moveIn})
		if err != nil {
			return err
		}
		remote := srv.Remote()
		voice.Start(ctx)
		go watchSignedIn(ctx, syncer, fail)
		log.Info().Msg("Atrium is on. It takes connections of your own account only, through the sync server")
		// Nothing listens here: no port, and so nothing to reach from outside.
		(&webaccess.Host{Log: log, Engine: syncer, Hub: hub, API: remote, AlwaysOn: true}).Run(ctx)
		log.Info().Msg("Shutting down")
		if err = context.Cause(ctx); !errors.Is(err, context.Canceled) {
			return err
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	agents := agent.NewAccess(filepath.Join(o.dataDir, "agent"), exe)
	agents.Installed = agent.WarmUp
	voice, err := handsfree.New(handsfree.Options{Log: log, Store: st, Media: md, Hub: hub, Coder: coder(o.demo), Dir: filepath.Join(o.dataDir, "handsfree")})
	if err != nil {
		return fmt.Errorf("open the hands-free settings: %w", err)
	}
	started := triggers.Options{Log: log, Store: st, Media: md, Hub: hub, File: filepath.Join(o.dataDir, "agent", "triggers.json"),
		Allowed: func() bool { return agents.Enabled() && agents.Level().Includes(agent.LevelRead) }}
	if t3 := coder(o.demo); t3 != nil {
		started.Coder = t3.(*handsfree.T3)
	}
	starts, err := triggers.New(started)
	if err != nil {
		return fmt.Errorf("open the triggers for agents: %w", err)
	}
	srv, err := api.New(api.Options{
		Log: log, Store: st, Media: md, Vault: keys, Hub: hub, Backend: backend, Scheduler: sched, Sync: syncer, Agent: agents, Push: pusher, Mail: mails, Calendar: calendars, Handsfree: voice, Triggers: starts, Token: token, Demo: o.demo, DataDir: o.dataDir,
		WebHost:        bridges.WebHost,
		Source:         source,
		Move:           moveOut,
		AllowedOrigins: strings.FieldsFunc(o.allowOrigins, func(r rune) bool { return r == ',' }),
	})
	if err != nil {
		return err
	}
	if moveOut != nil {
		moveOut.Moved = srv.ShowMoved
		done := make(chan struct{})
		go func() { defer close(done); moveOut.Run() }()
		defer func() { stop(); <-done }() // before the networks and the database close
	}
	if !o.demo {
		go srv.KeepSource(ctx, webaccess.NewLine(source))
	}
	// Optional: reading along in a browser. It connects to nothing until the person turns it on.
	web := &webaccess.Host{Log: log, Engine: syncer, Hub: hub, API: srv.Remote()}
	go web.Run(ctx)
	if !o.demo {
		go srv.KeepCloud(ctx)
	}

	ln, err := net.Listen("tcp", o.addr)
	if err != nil {
		return err
	}
	// Agents are an extra: a problem with their files must not stop the app.
	if err = agents.Start("http://" + ln.Addr().String()); err != nil {
		log.Warn().Err(err).Msg("AI agents cannot connect")
	}
	handler := srv.Handler()
	voice.Start(ctx)
	go srv.WarmThumbs(ctx) // thumbnails of new photos, before a chat shows them
	starts.Start(ctx)
	hs := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
	}
	errCh := make(chan error, 1)
	go func() { errCh <- hs.Serve(ln) }()

	ready, err := json.Marshal(map[string]any{
		"event": "ready", "version": version.Version, "port": ln.Addr().(*net.TCPAddr).Port, "token": token,
	})
	if err != nil {
		return err
	}
	fmt.Println(string(ready))

	select {
	case err = <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-ctx.Done():
	}
	log.Info().Msg("Shutting down")
	sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = hs.Shutdown(sctx)
	return nil
}

// coder is T3 Code on this computer. The demo never starts a real agent; ATRIUM_T3_CLI gives it, or a
// developer, another program that answers like `t3`.
func coder(demo bool) handsfree.Coder {
	cli := os.Getenv("ATRIUM_T3_CLI")
	if demo && cli == "" {
		return nil
	}
	return &handsfree.T3{CLI: cli}
}

// openSync opens the account and sync. name is what this computer is called when it signs in.
func openSync(dataDir, name string, log zerolog.Logger, st *store.Store, hub *events.Hub, mails *mail.Service, v *atrest.Vault) (*sync.Engine, error) {
	dir := filepath.Join(dataDir, "sync")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if name == "" {
		name, _ = os.Hostname()
	}
	e, err := sync.New(sync.Options{Log: log, Store: st, Mail: mails, Hub: hub, Dir: dir, Vault: v, DeviceName: name, Platform: runtime.GOOS})
	if err != nil {
		return nil, fmt.Errorf("open sync state: %w", err)
	}
	return e, nil
}

func requireLoopback(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if ip := net.ParseIP(host); host != "localhost" && (ip == nil || !ip.IsLoopback()) {
		return fmt.Errorf("refusing to listen on %q: the API is for this device only", host)
	}
	return nil
}

func newToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// megabytes reads a size in megabytes from the environment; 0 when it is not set or not a number.
func megabytes(name string) int64 {
	n, err := strconv.ParseInt(os.Getenv(name), 10, 64)
	if err != nil || n <= 0 || n > 1<<30 {
		return 0
	}
	return n << 20
}
