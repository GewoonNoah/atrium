package bridges

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"go.mau.fi/mautrix-telegram/pkg/connector"
	_ "modernc.org/sqlite" // the driver of the databases below

	"github.com/IAMichan/atrium/core/internal/backup"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/snapchat"
)

// This file lets internal/move take the sign-ins of a network to another Atrium. A sign-in may only
// be used in one place: two that use it break the keys, and the network signs both out. So a network
// is held first, and its files are only touched while it is.

// Hold stops a network without signing out of it. It stays off until Release, also when it is
// called before Start.
func (m *Manager) Hold(network string) {
	m.waitStarted(network)
	m.mu.Lock()
	if m.held == nil {
		m.held = map[string]bool{}
	}
	m.held[network] = true
	nb := m.nets[network]
	delete(m.nets, network)
	if nb != nil {
		for _, ls := range m.logins {
			if ls.nb == nb {
				ls.cancel()
			}
		}
	}
	m.mu.Unlock()
	if nb != nil {
		nb.stop()
		m.mu.Lock()
		if m.closing == nil {
			m.closing = map[string][]*sql.DB{}
		}
		m.closing[network] = append(m.closing[network], nb.db.RawDB)
		m.mu.Unlock()
	}
}

// closeWait is how long a held network gets to finish what it was doing. A variable for the tests.
var closeWait = 10 * time.Second

// closed waits until nothing uses the files of a held network any more. A pool that closes does not
// wait for a connection that is still in use. When that one closes later, SQLite tidies up by the
// name of the file, and damages the one that took its place.
func (m *Manager) closed(network string) error {
	for end := time.Now().Add(closeWait); ; time.Sleep(10 * time.Millisecond) {
		m.mu.Lock()
		open := slices.DeleteFunc(m.closing[network], func(db *sql.DB) bool { return db.Stats().OpenConnections == 0 })
		if len(open) == 0 {
			delete(m.closing, network)
		} else {
			m.closing[network] = open
		}
		m.mu.Unlock()
		if len(open) == 0 {
			return nil
		}
		if time.Now().After(end) {
			return errors.New("the network is still busy, try again in a moment")
		}
	}
}

// Release starts a network again that was held.
func (m *Manager) Release(network string) error {
	i := slices.IndexFunc(registry, func(c Connector) bool { return c.Network == network })
	if i < 0 {
		return fmt.Errorf("%s is not available in this build", network)
	}
	done := make(chan struct{})
	m.mu.Lock()
	held := m.held[network]
	if held {
		delete(m.held, network)
		if m.started == nil { // Start does it
			m.mu.Unlock()
			return nil
		}
		m.started[network] = done // whoever needs it waits, as at the start of the program
	}
	m.mu.Unlock()
	if !held {
		return nil
	}
	defer close(done)
	return m.startNetwork(m.ctx, m.bridgesDir(), registry[i])
}

func (m *Manager) isHeld(network string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.held[network]
}

func (nb *netBridge) stop() {
	nb.unwatch() // before the bridge closes its database
	nb.br.StopWithTimeout(5 * time.Second)
	nb.cancel()
	_ = nb.db.Close()
}

func (m *Manager) bridgesDir() string { return filepath.Join(m.dataDir, "bridges") }

// Movable lists the networks that work here and whose sign-in can be used on another computer.
// Snapchat runs in a window of the app, and Signal is not in the programs for a server.
func (m *Manager) Movable() []string {
	out := []string{}
	for _, c := range registry {
		if c.Network == snapchat.NetworkID || c.Network == "signal" {
			continue
		}
		if _, err := m.net(c.Network); err == nil {
			out = append(out, c.Network)
		}
	}
	return out
}

func (m *Manager) openDB(network, path string) (*sql.DB, error) {
	dsn, err := bridgeDSN(m.Vault, network, path)
	if err != nil {
		return nil, err
	}
	return sql.Open("sqlite", dsn)
}

// ExportNetwork copies what the connector of a held network keeps into dir.
func (m *Manager) ExportNetwork(ctx context.Context, network, dir string) error {
	if !m.isHeld(network) {
		return errors.New("the network is still on")
	}
	if err := m.closed(network); err != nil {
		return err
	}
	from := filepath.Join(m.bridgesDir(), network+".db")
	if _, err := os.Stat(from); err != nil {
		return err
	}
	db, err := m.openDB(network, from)
	if err != nil {
		return err
	}
	defer db.Close()
	if err = backup.CopyDB(ctx, db, filepath.Join(dir, network+".db")); err != nil {
		return err
	}
	if network != "telegram" {
		return nil
	}
	// A session of Telegram belongs to the keys that it was made with. Those can be in this build.
	nc := &connector.TelegramConnector{}
	if !(telegramSetup{}).Load(nc, m.bridgesDir(), m.Vault) {
		return nil
	}
	raw, err := json.Marshal(telegramKeys{ID: nc.Config.APIID, Hash: nc.Config.APIHash})
	if err != nil {
		return err
	}
	return os.WriteFile(telegramKeyFile(dir), raw, 0o600)
}

// CheckNetwork says whether the connector here can work with an exported network. The connectors
// number their tables; this version may be older than the one that made them.
func (m *Manager) CheckNetwork(ctx context.Context, network, dir string) error {
	nb, err := m.net(network)
	if err != nil {
		return err
	}
	theirs, err := m.openDB(network, filepath.Join(dir, network+".db"))
	if err != nil {
		return err
	}
	defer theirs.Close()
	var ok string
	if err = theirs.QueryRowContext(ctx, `PRAGMA quick_check(1)`).Scan(&ok); err != nil {
		return fmt.Errorf("the copy cannot be read: %w", err)
	} else if ok != "ok" {
		return fmt.Errorf("the copy is damaged: %s", ok)
	}
	have, err := versions(ctx, nb.db.RawDB)
	if err != nil {
		return err
	}
	want, err := versions(ctx, theirs)
	if err != nil {
		return err
	}
	for table, v := range want {
		if v > have[table] {
			name := network
			if n, ok := networks.Get(network); ok {
				name = n.Name
			}
			return fmt.Errorf("%s there is of an older version. Update that Atrium first", name)
		}
	}
	return nil
}

// versions reads the number of every group of tables. The library of a network can have its own.
// Those tables have a column compat. Without it, it is something else that is counted, such as the
// changes of an account in whatsmeow_app_state_version.
func versions(ctx context.Context, db *sql.DB) (map[string]int, error) {
	rows, err := db.QueryContext(ctx, `SELECT name FROM sqlite_master t WHERE type = 'table' AND name LIKE '%version'
		AND EXISTS (SELECT 1 FROM pragma_table_info(t.name) c WHERE c.name = 'compat')`)
	if err != nil {
		return nil, err
	}
	var tables []string
	for rows.Next() {
		var name string
		if err = rows.Scan(&name); err != nil {
			_ = rows.Close()
			return nil, err
		}
		tables = append(tables, name)
	}
	if err = errors.Join(rows.Err(), rows.Close()); err != nil {
		return nil, err
	}
	out := map[string]int{}
	for _, name := range tables {
		var v int
		q := `SELECT COALESCE(MAX(version), 0) FROM "` + strings.ReplaceAll(name, `"`, `""`) + `"` // #nosec G202 -- a quoted name
		if err = db.QueryRowContext(ctx, q).Scan(&v); err != nil {
			return nil, err
		}
		out[name] = v
	}
	return out, nil
}

// InstallNetwork puts the files that ExportNetwork made in the place of those of a held network.
// It can be done again when it was interrupted: what is still in dir is what has to go.
func (m *Manager) InstallNetwork(network, dir string) error {
	from := filepath.Join(dir, network+".db")
	if _, err := os.Stat(from); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err := os.MkdirAll(m.bridgesDir(), 0o700); err != nil {
		return err
	}
	if network == "telegram" {
		if err := os.Rename(telegramKeyFile(dir), telegramKeyFile(m.bridgesDir())); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	if err := m.ForgetNetwork(network); err != nil {
		return err
	}
	return os.Rename(from, filepath.Join(m.bridgesDir(), network+".db"))
}

// ForgetNetwork removes the sign-ins of a held network from this computer. The network itself is
// told nothing, because another Atrium uses them now.
func (m *Manager) ForgetNetwork(network string) error {
	if !m.isHeld(network) {
		return errors.New("the network is still on")
	}
	if err := m.closed(network); err != nil {
		return err
	}
	var all error
	for _, end := range []string{"-wal", "-shm", "-journal", ""} {
		if err := os.Remove(filepath.Join(m.bridgesDir(), network+".db"+end)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			all = errors.Join(all, err)
		}
	}
	return all
}
