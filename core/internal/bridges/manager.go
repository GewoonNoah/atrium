// Package bridges runs mautrix bridgev2 network connectors inside the Atrium
// process. Each network gets its own bridgev2.Bridge with its own SQLite
// database and a localMX connector that replaces the Matrix homeserver.
package bridges

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/rs/zerolog"
	telegram "go.mau.fi/mautrix-telegram/pkg/connector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/util/dbutil"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/bridgeconfig"
	"maunium.net/go/mautrix/bridgev2/commands"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/atrest"
	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/dbidle"
	"github.com/IAMichan/atrium/core/internal/egress"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/memlimit"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/t3code"
)

// Connector describes a compiled-in network connector.
type Connector struct {
	Network string
	// New returns a configured, not yet initialized connector.
	New func() (bridgev2.NetworkConnector, error)
	// Flows limits and orders the login methods the app offers, best first.
	// Empty means all of them.
	Flows []string
	// Setup is set when the network needs something before the first login.
	Setup Setup
	// MarksViewOnce is set for a connector that has no way to leave view-once media out. It then
	// marks them, and localMX keeps only a card.
	MarksViewOnce bool
	// CanMarkViewOnce is set for a connector that leaves view-once media out, but can also mark them.
	// It does when the person wants to keep them, see keep.go.
	CanMarkViewOnce bool
	// Later is set for a connector that can fetch files after the message came in, see later.go.
	Later bool
	// Renew is set for a connector whose clients stay off once they were disconnected. A
	// reconnect then makes a new client from what is stored of the login.
	Renew bool
	// HistoryOnPhone is set when older messages come from the user's own phone, so all of them can
	// be asked for without bothering a server, see wholehistory.go.
	HistoryOnPhone bool
	// HistoryHere is set when the network hands over all there is while linking. What was not imported
	// then is on this computer.
	HistoryHere bool
	// ForgetHistory removes the messages of one chat that the connector keeps on this computer until
	// they are imported. Only for networks that have those.
	ForgetHistory func(ctx context.Context, nb *netBridge, portal *bridgev2.Portal) error
	// HistoryPause is set when the network has the older messages itself: how long the import of all of
	// them waits between two pages, see slowhistory.go.
	HistoryPause time.Duration
	// TypingNeedsViewer is set when the network only tells who is typing while the user has a chat
	// open, see viewing.go.
	TypingNeedsViewer bool
	// StandIn is set when it is enough to be online to hear who is typing, in any chat. It makes the
	// chat that the connector takes for an open one then, see online.go.
	StandIn func() *bridgev2.Portal
	// ReadsOnSend is set when the network wants to hear that the chat was read before something is
	// sent, see readonsend.go.
	ReadsOnSend bool
	// Pace is how fast an account may send, and whether reaching new people has a limit, see pace.go.
	Pace Pace
}

// Setup asks the user for values a connector needs once, such as API keys.
type Setup interface {
	// Load applies saved values and reports whether the connector is ready.
	Load(nc bridgev2.NetworkConnector, dir string, v *atrest.Vault) bool
	Step() *model.LoginStep
	Save(nc bridgev2.NetworkConnector, dir string, v *atrest.Vault, fields map[string]string) error
}

var registry []Connector

// Register adds a connector; called from init functions in this package.
func Register(c Connector) { registry = append(registry, c) }

type netBridge struct {
	network string
	conn    Connector
	dir     string
	ready   atomic.Bool
	br      *bridgev2.Bridge
	mx      *localMX
	db      *dbutil.Database
	phone   phone              // only set by tests, see phoneOf
	cancel  context.CancelFunc // ends what goes on next to the bridge
	unwatch func()             // see dbidle
}

// Manager owns all bridges and implements the API backend.
type Manager struct {
	// Vault seals the databases and keys on the disk of a server; nil on a computer. Set it before Start.
	Vault *atrest.Vault
	// SignIns seals only the databases, on a computer. Nil when there is no key now. The networks in
	// locked are off, because theirs is sealed and there is no key. See sealed.go.
	SignIns *atrest.Vault
	// Private says whether the user reads a chat without telling the other side. Set it before Start.
	Private func(context.Context, *model.Chat) bool
	// ReadsOnAnswer says whether an answer in such a chat tells it after all. Set it before Start.
	ReadsOnAnswer func(context.Context) bool
	// TellsStories says whether people may know that the user looked at their story. Without it nobody
	// is told. Set it before Start.
	TellsStories func(context.Context) bool
	locked       map[string]bool

	log     zerolog.Logger
	store   *store.Store
	media   *media.Store
	dataDir string

	mu     sync.RWMutex
	nets   map[string]*netBridge
	logins map[string]*loginSession
	held   map[string]bool // networks that stay off, see move.go
	// closing has the databases of held networks that may still have a connection open.
	closing map[string][]*sql.DB
	ctx     context.Context

	// accountMu keeps a late connection state from bringing back an account that
	// is being removed, see SendBridgeStatus.
	accountMu sync.Mutex

	// started has a channel per network that closes once that network has started
	// or failed to. Filled by Start before anything reads it; Release replaces one, under mu.
	started map[string]chan struct{}

	// repairs limits background scans of the shared message store across networks.
	repairs chan struct{}

	// waiters holds a waiter per event ID, see act.
	waiters sync.Map

	// retries holds the means to fetch files again that were not downloaded for lack of disk space.
	retries mediaRetries
	// history has the import of everything of each network that gives older messages, see wholehistory.go.
	history []*historyImport
	// stories remembers when Instagram was asked for them, see stories.go.
	stories storyKeeper
	// aside sends typing and read receipts next to the queue of a chat, see aside.go.
	aside asideLanes
	// out is the way out of each chat, see outbox.go.
	out outbox
	// paces keeps an account from sending or reaching new people too fast, see pace.go.
	paces paces
	// changes has the edits and deletes without an answer by event ID, see undo.go.
	changes sync.Map
	// lines looks after the connections, see line.go.
	lines lineStates
	// viewers holds the open chat of each account, see viewing.go.
	viewers viewers
	// drafts holds who is writing now, see typed.go.
	drafts drafts
	// own lets what the user sends go before the import, see ownfirst.go.
	own ownFirst
	// docPages has the page count of documents that just came in, by WhatsApp message ID.
	docPages sync.Map
	// book has the calls that are going on and callers what places them per account, see calls.go.
	book *calls.Book
	// hangingUp counts the calls that a network still has to hear the end of.
	hangingUp sync.WaitGroup
	// ownCalls has the message IDs of WhatsApp calls that rang here, see keepCall.
	ownCalls sync.Map
	callers  sync.Map
	// packs has the sticker packs that were opened by account and link, and packStickers which sticker
	// of a pack a file is by network and file, see stickers.go.
	packs, packStickers sync.Map
	// reconnects has a lock per account, so that one reconnect is done before the next, see Reconnect.
	reconnects sync.Map
}

func NewManager(log zerolog.Logger, st *store.Store, md *media.Store, dataDir string) *Manager {
	m := &Manager{
		log:     log.With().Str("component", "bridges").Logger(),
		store:   st,
		media:   md,
		dataDir: dataDir,
		nets:    make(map[string]*netBridge),
		locked:  make(map[string]bool),
		logins:  make(map[string]*loginSession),
		book:    calls.NewBook(st.Emit),
		repairs: make(chan struct{}, 1),
	}
	for _, c := range registry {
		if c.historySource() != "" {
			m.history = append(m.history, &historyImport{conn: c})
		}
	}
	return m
}

// AccountID is the stable API ID of a login on a network.
func AccountID(network string, loginID networkid.UserLoginID) string {
	if loginID == "" {
		return ""
	}
	h := sha256.Sum256([]byte(network + "\x00" + string(loginID)))
	return "a" + hex.EncodeToString(h[:9])
}

func bridgeDSN(v *atrest.Vault, network, path string) (string, error) {
	q := url.Values{}
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Add("_pragma", "busy_timeout(10000)")
	if memlimit.Low() { // there is a database for every network, with four connections each
		q.Add("_pragma", "cache_size(-512)")
	}
	q.Set("_txlock", "immediate")
	return v.DSN(VaultDB(network), path, q)
}

// VaultDB is what the vault calls the database of a network.
func VaultDB(network string) string { return "bridge/" + network }

func bridgeConfig() *bridgeconfig.BridgeConfig {
	all := &bridgeconfig.Permissions{SendEvents: true, Commands: true, Login: true, DoublePuppet: true, Admin: true}
	return &bridgeconfig.BridgeConfig{
		// Commands are not used; no message can start with this.
		CommandPrefix:             "\x00atrium",
		SplitPortals:              true,
		AsyncEvents:               false,
		BridgeMatrixLeave:         true, // the leave button
		PhoneNumbersInProfile:     true,
		DeduplicateMatrixMessages: true,
		TagOnlyOnCreate:           true,
		MuteOnlyOnCreate:          true,
		BridgeMute:                true,
		PortalEventBuffer:         64,
		CrossRoomReplies:          true,
		TransientStateDebounce:    5 * time.Second,
		SendReconnectWait:         10 * time.Second,
		// The bridge library does not reconnect at all when this is under a minute.
		UnknownErrorAutoReconnect:     time.Minute,
		UnknownErrorMaxAutoReconnects: 10,
		CleanupOnLogout: bridgeconfig.CleanupOnLogouts{
			Enabled: true,
			Manual: bridgeconfig.CleanupOnLogout{
				Private: bridgeconfig.CleanupActionDelete, Relayed: bridgeconfig.CleanupActionDelete,
				SharedNoUsers: bridgeconfig.CleanupActionDelete, SharedHasUsers: bridgeconfig.CleanupActionDelete,
			},
		},
		Permissions: bridgeconfig.PermissionConfig{ServerName: all, "*": all},
		Backfill: bridgeconfig.BackfillConfig{
			Enabled:              true,
			MaxInitialMessages:   100,
			MaxCatchupMessages:   500,
			UnreadHoursThreshold: 720,
			Queue: bridgeconfig.BackfillQueueConfig{
				Enabled: true, BatchSize: 100, BatchDelay: 20, MaxBatches: 5,
				// The import that runs by itself does not ask the phone; LoadHistory does.
				Manual: true,
			},
		},
	}
}

// Start begins starting every compiled-in connector and returns without waiting
// for them, so the API can show the stored chats at once. Whatever needs a network
// waits for that one network (see net). A network that fails to start is logged
// and skipped; the others keep working.
func (m *Manager) Start(ctx context.Context) error {
	m.ctx = ctx
	dir := filepath.Join(m.dataDir, "bridges")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	// Networks start in parallel: each opens its own database and bridge.
	m.mu.Lock()
	m.started = make(map[string]chan struct{}, len(registry))
	for _, c := range registry {
		m.started[c.Network] = make(chan struct{})
	}
	started := maps.Clone(m.started)
	m.mu.Unlock()
	for _, c := range registry {
		done := started[c.Network]
		go func(c Connector) {
			defer close(done)
			if m.isHeld(c.Network) || !m.readySignIn(ctx, c.Network) {
				return
			}
			if err := m.startNetwork(ctx, dir, c); err != nil {
				m.log.Error().Err(err).Str("network", c.Network).Msg("Network failed to start")
			}
		}(c)
	}
	go m.failLeftovers(ctx, time.Now().UnixMilli())
	go m.watchSleep(ctx)
	go m.watchStories(ctx)
	go m.resumeHistoryImport(ctx)
	return nil
}

func (m *Manager) startNetwork(ctx context.Context, dir string, c Connector) error {
	nc, err := c.New()
	if err != nil {
		return err
	}
	if wa, ok := nc.(*whatsapp.WhatsAppConnector); ok {
		nc = &waConnector{WhatsAppConnector: wa, m: m}
	}
	if tc, ok := nc.(*telegram.TelegramConnector); ok {
		nc = &tgConnector{TelegramConnector: tc, m: m}
	}
	if t3, ok := nc.(*t3code.Connector); ok {
		t3.Changed = m.coderChanged
	}
	if egress.On() {
		nc = guarded(nc)
	}
	marks := c.MarksViewOnce || m.marksViewOnce(ctx, c, nc)
	path := filepath.Join(dir, c.Network+".db")
	vault, err := m.vaultFor(path)
	if err != nil {
		return err
	}
	dsn, err := bridgeDSN(vault, c.Network, path)
	if err != nil {
		return err
	}
	db, err := dbutil.NewWithDialect(dsn, "sqlite")
	if err != nil {
		return err
	}
	db.RawDB.SetMaxOpenConns(4)
	log := m.log.With().Str("network", c.Network).Logger()
	db.Log = dbutil.ZeroLogger(log.With().Str("db_section", "main").Logger())
	ctx, cancel := context.WithCancel(ctx)
	mx := newLocalMX(m, c.Network)
	cfg := bridgeConfig()
	cfg.ViewLimitedMedia = marks
	br := bridgev2.NewBridge(networkid.BridgeID(c.Network), db, log, cfg, mx, nc, func(br *bridgev2.Bridge) bridgev2.CommandProcessor {
		return commands.NewProcessor(br)
	})
	if dl, ok := nc.(bridgev2.DirectMediableNetwork); ok && c.Later {
		dl.SetUseDirectMedia()
	}
	nb := &netBridge{network: c.Network, conn: c, dir: dir, br: br, mx: mx, db: db, cancel: cancel, unwatch: dbidle.Watch(db.RawDB)}
	nb.ready.Store(c.Setup == nil || c.Setup.Load(nc, dir, m.Vault))
	m.mu.Lock()
	m.nets[c.Network] = nb
	m.mu.Unlock()
	if err = m.startBridge(log.WithContext(ctx), nb); err != nil {
		m.mu.Lock()
		delete(m.nets, c.Network)
		m.mu.Unlock()
		nb.unwatch()
		cancel()
		_ = db.Close()
		return err
	}
	m.log.Info().Str("network", c.Network).Msg("Network started")
	go m.repairHistory(ctx, nb)
	if c.Later {
		go m.fetchLater(ctx, nb)
	}
	return nil
}

// repairHistory leaves readers free for the inbox. Only the local repairs take
// turns: connecting, receiving messages and fetching files don't wait for them.
func (m *Manager) repairHistory(ctx context.Context, nb *netBridge) {
	select {
	case m.repairs <- struct{}{}:
	case <-ctx.Done():
		return
	}
	for _, repair := range []func(context.Context, *netBridge){
		m.restoreMedia, m.restoreTexts, m.markLostFiles, m.restoreCalls, m.repairGroupReads,
	} {
		if ctx.Err() != nil {
			break
		}
		repair(ctx, nb)
	}
	<-m.repairs
	// This can wait for the phone, so let the next network go first.
	if nb.network == "whatsapp" && ctx.Err() == nil {
		m.backfillFileFacts(ctx, nb)
	}
}

// Stop shuts all bridges down.
func (m *Manager) Stop() {
	// One that is still starting must not be left running with its database open.
	for _, c := range registry {
		m.waitStarted(c.Network)
	}
	m.stopViewing()
	m.stopDrafts()
	m.mu.Lock()
	nets := make([]*netBridge, 0, len(m.nets))
	for _, nb := range m.nets {
		nets = append(nets, nb)
	}
	for _, ls := range m.logins {
		ls.cancel()
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for _, nb := range nets {
		wg.Add(1)
		go func(nb *netBridge) {
			defer wg.Done()
			nb.stop()
		}(nb)
	}
	wg.Wait()
}

func (m *Manager) waitStarted(network string) {
	m.mu.RLock()
	done := m.started[network]
	m.mu.RUnlock()
	if done != nil {
		<-done
	}
}

// hasStarted says whether a network is done starting, also when that failed.
func (m *Manager) hasStarted(network string) bool {
	m.mu.RLock()
	done := m.started[network]
	m.mu.RUnlock()
	select {
	case <-done:
		return true
	default:
		return done == nil
	}
}

var errHeld = errors.New("This network is being moved to another Atrium")

// net returns a started network, and waits for it while it is starting. Code that
// runs as part of starting a network (localMX) must not call this.
func (m *Manager) net(network string) (*netBridge, error) {
	m.waitStarted(network)
	m.mu.RLock()
	defer m.mu.RUnlock()
	nb, ok := m.nets[network]
	if m.held[network] {
		return nil, errHeld
	}
	if m.locked[network] {
		return nil, errLocked
	}
	if !ok {
		return nil, fmt.Errorf("%s is not available in this build", network)
	}
	return nb, nil
}

// Networks lists the catalogue with availability and login flows.
func (m *Manager) Networks() []model.Network {
	out := make([]model.Network, 0, len(networks.Catalogue))
	for _, n := range networks.Catalogue {
		net := model.Network{ID: n.ID, Name: n.Name, Letter: n.Letter, Color: n.Color, Status: "planned", LoginFlows: []model.LoginFlow{}}
		if nb, err := m.net(n.ID); err == nil {
			net.Status = "available"
			for _, f := range nb.loginFlows() {
				name, description := describeFlow(n.ID, f)
				net.LoginFlows = append(net.LoginFlows, model.LoginFlow{ID: f.ID, Name: name, Description: description})
			}
		}
		out = append(out, net)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Status == "available" && out[j].Status != "available" })
	return out
}

// loginFlows returns the offered login methods in the preferred order.
func (nb *netBridge) loginFlows() []bridgev2.LoginFlow {
	all := nb.br.Network.GetLoginFlows()
	if len(nb.conn.Flows) == 0 {
		return all
	}
	out := make([]bridgev2.LoginFlow, 0, len(nb.conn.Flows))
	for _, id := range nb.conn.Flows {
		if i := slices.IndexFunc(all, func(f bridgev2.LoginFlow) bool { return f.ID == id }); i >= 0 {
			out = append(out, all[i])
		}
	}
	return out
}

// findLogin locates the bridge login behind an API account ID.
func (m *Manager) findLogin(ctx context.Context, accountID string) (*netBridge, *bridgev2.UserLogin, error) {
	acc, err := m.store.GetAccount(ctx, accountID)
	if err != nil {
		return nil, nil, err
	}
	nb, err := m.net(acc.Network)
	if err != nil {
		return nil, nil, err
	}
	user, err := nb.br.GetExistingUserByMXID(ctx, userMXID)
	if err != nil || user == nil {
		return nb, nil, store.ErrNotFound
	}
	for _, ul := range user.GetUserLogins() {
		if AccountID(acc.Network, ul.ID) == accountID {
			return nb, ul, nil
		}
	}
	return nb, nil, store.ErrNotFound
}

// anyAccount returns an account of the network, for portals without a
// receiver (only when split portals are off).
func (m *Manager) anyAccount(network string) string {
	accs, err := m.store.ListAccounts(context.Background())
	if err != nil {
		return ""
	}
	for _, a := range accs {
		if a.Network == network {
			return a.ID
		}
	}
	return ""
}

func (m *Manager) accountForChat(ctx context.Context, chatID string) string {
	accountID, err := m.store.ChatAccountID(ctx, chatID)
	if err != nil {
		return ""
	}
	return accountID
}

// Reconnect drops and re-establishes an account's connection.
func (m *Manager) Reconnect(ctx context.Context, accountID string) error {
	nb, ul, err := m.findLogin(ctx, accountID)
	if err != nil {
		return err
	}
	lock, _ := m.reconnects.LoadOrStore(accountID, &sync.Mutex{})
	go func() {
		turn := lock.(*sync.Mutex)
		turn.Lock()
		defer turn.Unlock()
		if m.gone(nb) {
			return
		}
		lctx := ul.Log.WithContext(m.ctx)
		// Not ul.Disconnect: that works once per login. The next reconnect would connect a client that
		// still is, and what holds or stops the network later would leave it connected.
		ul.BridgeState.StopUnknownErrorReconnect()
		ul.Client.Disconnect()
		if nb.conn.Renew {
			if err := nb.br.Network.LoadUserLogin(lctx, ul); err != nil {
				ul.Log.Err(err).Msg("Could not renew the client for a reconnect")
				return
			}
		}
		ul.Client.Connect(lctx)
		if m.gone(nb) { // held while it connected
			ul.Client.Disconnect()
		}
	}()
	return nil
}

// gone says whether a network was held since nb was looked up, see Hold.
func (m *Manager) gone(nb *netBridge) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.nets[nb.network] != nb
}

// Logout signs out of the network and removes all local data of the account.
func (m *Manager) Logout(ctx context.Context, accountID string) error {
	_, ul, err := m.findLogin(ctx, accountID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return err
	}
	m.endCalls(accountID)
	if ul != nil {
		ul.Logout(ctx)
	}
	m.accountMu.Lock()
	defer m.accountMu.Unlock()
	return m.store.DeleteAccount(ctx, accountID)
}
