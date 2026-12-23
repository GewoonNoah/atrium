package bridges

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Sending that takes long is hard to look into afterwards: the desktop app keeps no log. So what
// took longer than slowAfter gets a line in a small file next to the database, with how long it
// took and what it waited for. No text, names, numbers or IDs, and it never leaves the computer.

const (
	slowAfter   = 3 * time.Second
	slowLogName = "slow-sends.log"
	slowLogMax  = 200_000 // bytes; then it starts again, and the last one is kept
)

type slowSend struct {
	Network string
	Chat    string // dm or group
	Type    string
	Took    time.Duration
	Waited  time.Duration // for the account to be connected
	Tries   int
	Resets  int    // how often the connection was renewed for it
	Where   string // what the sending code was doing after a few seconds
	Sent    bool
}

var slowLogMu sync.Mutex

func (m *Manager) noteSlow(s slowSend) {
	if s.Took < slowAfter {
		return
	}
	m.log.Warn().Str("network", s.Network).Str("chat", s.Chat).Str("type", s.Type).Bool("sent", s.Sent).
		Dur("took", s.Took).Dur("waited", s.Waited).Int("tries", s.Tries).Int("resets", s.Resets).Str("where", s.Where).
		Msg("Sending took long")
	if m.Vault != nil {
		return // nothing on the disk of a server says when somebody wrote
	}
	line, err := json.Marshal(map[string]any{
		"at": time.Now().Format(time.RFC3339), "network": s.Network, "chat": s.Chat, "type": s.Type, "sent": s.Sent,
		"took_ms": s.Took.Milliseconds(), "waited_ms": s.Waited.Milliseconds(), "tries": s.Tries, "resets": s.Resets, "where": s.Where,
	})
	if err != nil {
		return
	}
	slowLogMu.Lock()
	defer slowLogMu.Unlock()
	path := filepath.Join(m.dataDir, slowLogName)
	if info, err := os.Stat(path); err == nil && info.Size() > slowLogMax {
		_ = os.Rename(path, path+".old")
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	_, _ = f.Write(append(line, '\n'))
	_ = f.Close()
}

// whereSending names the functions that messages are in right now, innermost first.
func whereSending() string {
	buf := make([]byte, 4<<20)
	return sendingIn(string(buf[:runtime.Stack(buf, true)]))
}

// sendingIn reads that from a dump of all goroutines. It only takes names of functions: a dump has
// no text of messages, but there is no need to keep the rest.
func sendingIn(dump string) string {
	var out []string
	for _, g := range strings.Split(dump, "\n\n") {
		if !strings.Contains(g, ".(*Portal).handleMatrixMessage(") {
			continue
		}
		var names []string
		for _, l := range strings.Split(g, "\n") {
			at := strings.LastIndexByte(l, '(')
			if at <= 0 || strings.HasPrefix(l, "\t") || strings.HasPrefix(l, "goroutine ") {
				continue
			}
			name := l[:at]
			if !strings.Contains(name, "mau") { // go.mau.fi and maunium.net: the connectors and the bridge
				continue
			}
			name = name[strings.LastIndexByte(name, '/')+1:]
			names = append(names, name)
			if len(names) == 4 || strings.HasSuffix(name, ".handleMatrixMessage") {
				break
			}
		}
		out = append(out, strings.Join(names, " < "))
		if len(out) == 3 {
			break
		}
	}
	return strings.Join(out, " | ")
}
