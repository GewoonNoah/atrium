// Package seed fills a database with synthetic data: many chats, messages
// and contacts on many networks. It exists to measure Atrium with a heavy
// account (see docs/performance.md) and is used by cmd/atrium-seed and by
// the benchmarks of the store. Nothing in it is real.
package seed

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"math/rand/v2"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite" // pure-Go SQLite driver, registered as "sqlite"

	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Size says how much to generate.
type Size struct {
	Networks int
	Chats    int
	Messages int
	Contacts int
	Photos   int
}

// Heavy is the account Atrium must stay instant with.
var Heavy = Size{Networks: 10, Chats: 5000, Messages: 500_000, Contacts: 10_000, Photos: 120}

// Medium is a tenth of Heavy, quick enough for tests.
var Medium = Size{Networks: 10, Chats: 500, Messages: 50_000, Contacts: 1000, Photos: 40}

// Small is for unit tests and short benchmarks.
var Small = Size{Networks: 5, Chats: 120, Messages: 6000, Contacts: 250, Photos: 12}

// Named returns a size by name: small, medium or heavy.
func Named(name string) (Size, bool) {
	switch strings.ToLower(name) {
	case "small":
		return Small, true
	case "medium":
		return Medium, true
	case "heavy", "":
		return Heavy, true
	}
	return Size{}, false
}

// Stats is what was written.
type Stats struct {
	Accounts, Contacts, Identities, Chats, Messages, Media int
	DBBytes, MediaBytes                                    int64
	Took                                                   time.Duration
}

type contact struct {
	id, name, network, remote, handle, avatar string
}

type chat struct {
	id, room, network, account, kind, title, other string
	members                                        []contact
	n                                              int
	lastTS                                         int64
}

// Generate writes a complete data directory into dir: atrium.db and media/.
// The same seed always gives the same data (apart from "now").
func Generate(ctx context.Context, dir string, size Size, seed uint64) (Stats, error) {
	started := time.Now()
	var stats Stats
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return stats, err
	}
	dbPath := filepath.Join(dir, "atrium.db")
	// Let the real code create the schema, so the seed can never drift from it.
	st, err := store.Open(ctx, dbPath, nil)
	if err != nil {
		return stats, err
	}
	if err = st.Close(); err != nil {
		return stats, err
	}
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		return stats, err
	}
	q := url.Values{}
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "synchronous(OFF)")
	q.Add("_pragma", "temp_store(MEMORY)")
	q.Add("_pragma", "cache_size(-200000)")
	db, err := sql.Open("sqlite", "file:"+dbPath+"?"+q.Encode())
	if err != nil {
		return stats, err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	rng := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))
	g := &gen{rng: rng, db: db, ctx: ctx, md: md, size: size, now: time.Now().UnixMilli()}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return stats, err
	}
	defer func() { _ = tx.Rollback() }()
	g.tx = tx
	if err = g.run(&stats); err != nil {
		return stats, err
	}
	if err = tx.Commit(); err != nil {
		return stats, err
	}
	if _, err = db.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		return stats, err
	}
	if _, err = db.ExecContext(ctx, `PRAGMA optimize`); err != nil {
		return stats, err
	}
	if fi, err := os.Stat(dbPath); err == nil {
		stats.DBBytes = fi.Size()
	}
	stats.Took = time.Since(started)
	return stats, nil
}

type gen struct {
	rng  *rand.Rand
	db   *sql.DB
	tx   *sql.Tx
	ctx  context.Context
	md   *media.Store
	size Size
	now  int64

	nets     []networks.Info
	accounts map[string]string
	contacts []contact
	byNet    map[string][]contact
	photos   []mediaRef
	files    []mediaRef
	avatars  []string
	words    []string
	cum      []float64
}

type mediaRef struct {
	id, mime, name, kind string
	size                 int64
	w, h                 int
}

func (g *gen) exec(q string, args ...any) error {
	_, err := g.tx.ExecContext(g.ctx, q, args...)
	return err
}

func (g *gen) run(stats *Stats) error {
	g.buildVocabulary()
	if err := g.makeMedia(stats); err != nil {
		return err
	}
	if err := g.makeAccounts(stats); err != nil {
		return err
	}
	if err := g.makeContacts(stats); err != nil {
		return err
	}
	chats, err := g.makeChats(stats)
	if err != nil {
		return err
	}
	if err = g.makeMessages(chats, stats); err != nil {
		return err
	}
	return g.finish(chats)
}

// --- vocabulary --------------------------------------------------------------

var common = strings.Fields(`the be to of and a in that have I it for not on with he as you do at this but his by from they we say her she or an will my one all
would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other
than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us meeting call
tomorrow tonight lunch dinner coffee flight train invoice payment photo picture document contract deadline project update release review design budget
birthday holiday weekend plan ticket booking hotel restaurant doctor appointment delivery package order refund thanks sorry great awesome perfect agreed
done soon later today morning evening monday tuesday wednesday thursday friday saturday sunday maybe okay yes please help question answer idea problem
solution report schedule agenda notes draft version feedback team client customer office home garden kitchen car bike weather rain sun snow music movie
book game match score win lose play running swimming training`)

func (g *gen) buildVocabulary() {
	g.words = append(g.words, common...)
	syl := []string{"ba", "ko", "ri", "mu", "sa", "te", "lo", "vi", "no", "pa", "de", "fu", "gi", "ha", "ju", "ke", "la", "mo", "ne", "po", "qua", "ro", "su", "ti", "ve", "wo", "xe", "za"}
	for len(g.words) < 3000 {
		n := 2 + g.rng.IntN(3)
		var b strings.Builder
		for i := 0; i < n; i++ {
			b.WriteString(syl[g.rng.IntN(len(syl))])
		}
		g.words = append(g.words, b.String())
	}
	// Zipf: a few words are everywhere, most are rare.
	g.cum = make([]float64, len(g.words))
	sum := 0.0
	for i := range g.words {
		sum += 1 / math.Pow(float64(i+1), 1.05)
		g.cum[i] = sum
	}
}

func (g *gen) word() string {
	x := g.rng.Float64() * g.cum[len(g.cum)-1]
	return g.words[sort.SearchFloat64s(g.cum, x)]
}

func (g *gen) sentence() string {
	n := 2 + int(g.rng.ExpFloat64()*6)
	if n > 60 {
		n = 60
	}
	var b strings.Builder
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(g.word())
	}
	s := b.String()
	return strings.ToUpper(s[:1]) + s[1:]
}

// --- media -------------------------------------------------------------------

func (g *gen) picture(w, h int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	r0, g0, b0 := g.rng.IntN(256), g.rng.IntN(256), g.rng.IntN(256)
	dx, dy := g.rng.Float64()*3, g.rng.Float64()*3
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			v := math.Sin(float64(x)*dx/float64(w)*6+float64(y)*dy/float64(h)*6) * 50
			img.SetRGBA(x, y, color.RGBA{uint8(clamp(float64(r0) + v + float64(x*40/w))), uint8(clamp(float64(g0) + v + float64(y*40/h))), uint8(clamp(float64(b0) - v)), 255})
		}
	}
	// A little grain, as real photos have.
	for i := 0; i < w*h/20; i++ {
		img.SetRGBA(g.rng.IntN(w), g.rng.IntN(h), color.RGBA{uint8(g.rng.IntN(256)), uint8(g.rng.IntN(256)), uint8(g.rng.IntN(256)), 255})
	}
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 82})
	return buf.Bytes()
}

func clamp(v float64) float64 { return math.Max(0, math.Min(255, v)) }

func (g *gen) putMedia(raw []byte, mime, name string) (mediaRef, error) {
	id, size, err := g.md.Put(bytes.NewReader(raw))
	if err != nil {
		return mediaRef{}, err
	}
	if err = g.exec(`INSERT OR IGNORE INTO media (id, mime, name, size) VALUES (?, ?, ?, ?)`, id, mime, name, size); err != nil {
		return mediaRef{}, err
	}
	return mediaRef{id: id, mime: mime, name: name, size: size}, nil
}

func (g *gen) makeMedia(stats *Stats) error {
	for i := 0; i < 40; i++ {
		m, err := g.putMedia(g.picture(192, 192), "image/jpeg", fmt.Sprintf("avatar-%d.jpg", i))
		if err != nil {
			return err
		}
		g.avatars = append(g.avatars, m.id)
	}
	for i := 0; i < g.size.Photos; i++ {
		w, h := 1280, 960
		if i%3 == 1 {
			w, h = 960, 1280
		}
		m, err := g.putMedia(g.picture(w, h), "image/jpeg", fmt.Sprintf("IMG_%04d.jpg", i))
		if err != nil {
			return err
		}
		m.kind, m.w, m.h = "image", w, h
		g.photos = append(g.photos, m)
	}
	kinds := []struct{ kind, mime, ext string }{{"video", "video/mp4", "mp4"}, {"audio", "audio/ogg", "ogg"}, {"file", "application/pdf", "pdf"}}
	for i := 0; i < 24; i++ {
		k := kinds[i%len(kinds)]
		raw := make([]byte, 20_000+g.rng.IntN(80_000))
		for j := range raw {
			raw[j] = byte(g.rng.UintN(256))
		}
		m, err := g.putMedia(raw, k.mime, fmt.Sprintf("file-%d.%s", i, k.ext))
		if err != nil {
			return err
		}
		m.kind = k.kind
		g.files = append(g.files, m)
	}
	stats.Media = len(g.avatars) + len(g.photos) + len(g.files)
	for _, set := range [][]mediaRef{g.photos, g.files} {
		for _, m := range set {
			stats.MediaBytes += m.size
		}
	}
	return nil
}

// --- accounts, contacts -------------------------------------------------------

var firstNames = strings.Fields(`Sanne Daan Emma Lars Noor Finn Lotte Milan Eva Sem Julia Thijs Anna Bram Lisa Ruben Fleur Jesse Iris Tim Mila Gijs Roos Joris
Femke Stijn Amber Niels Saar Koen Maud Olaf Nina Hugo Lena Cas Yara Mees Tess Jan Piet Karin Marit Wout Ilse Sjoerd Hanna Dirk Elif Omar Aisha Luca Sofia Marco Chiara
Anil Priya Mateo Clara Pablo Ines Jonas Freya Erik Astrid Henrik Maja Tomas Petra Karel Eliska Nico Zoe Leon Mara`)

var lastNames = strings.Fields(`de Vries Jansen Bakker Visser Smit Meijer Mulder Bos Vos Peters Hendriks Dekker Brouwer Dijkstra Kok Jacobs Willems Maas Schouten
Hoekstra Koster Prins Huisman Peeters Janssens Maes Claes Wouters Hofman Kuiper Veenstra Postma Verbeek Kramer Evers Lammers Groen Ellis Moreno Rossi Novak
Berg Lund Koch Weber Silva Costa Kaya Patel Khan Singh Nguyen Park`)

func (g *gen) makeAccounts(stats *Stats) error {
	g.nets = networks.Catalogue
	n := min(g.size.Networks, len(g.nets))
	g.nets = g.nets[:n]
	g.accounts = map[string]string{}
	for _, nw := range g.nets {
		id := "a-" + nw.ID
		g.accounts[nw.ID] = id
		if err := g.exec(`INSERT INTO accounts (id, network, display_name, handle, state, created_at) VALUES (?, ?, ?, ?, 'connected', ?)`,
			id, nw.ID, "Me on "+nw.Name, "me."+nw.ID, g.now-int64(time.Hour/time.Millisecond)*24*400); err != nil {
			return err
		}
		stats.Accounts++
	}
	return nil
}

func phoneNetwork(id string) bool {
	return id == "whatsapp" || id == "signal" || id == "telegram" || id == "gmessages"
}

func (g *gen) makeContacts(stats *Stats) error {
	g.byNet = map[string][]contact{}
	// Network popularity: the first networks have most contacts.
	pick := func() networks.Info {
		x := g.rng.Float64()
		i := int(float64(len(g.nets)) * x * x)
		return g.nets[min(i, len(g.nets)-1)]
	}
	names := make([]string, 0, g.size.Contacts)
	for i := 0; i < g.size.Contacts; i++ {
		var name string
		switch {
		case i > 40 && g.rng.IntN(50) == 0:
			name = names[g.rng.IntN(len(names))] // the same person on another network
		default:
			name = firstNames[g.rng.IntN(len(firstNames))] + " " + lastNames[g.rng.IntN(len(lastNames))]
		}
		names = append(names, name)
		nw := pick()
		c := contact{id: fmt.Sprintf("p%05d", i), name: name, network: nw.ID}
		if phoneNetwork(nw.ID) {
			c.remote = fmt.Sprintf("316%08d", g.rng.IntN(100_000_000))
			c.handle = "+" + c.remote
		} else {
			c.remote = fmt.Sprintf("u%05d-%s", i, nw.ID)
			c.handle = "@" + strings.ToLower(strings.ReplaceAll(name, " ", ".")) + fmt.Sprint(i%97)
		}
		if g.rng.IntN(10) < 6 {
			c.avatar = g.avatars[g.rng.IntN(len(g.avatars))]
		}
		if err := g.exec(`INSERT INTO contacts (id, display_name, avatar) VALUES (?, ?, ?)`, c.id, c.name, c.avatar); err != nil {
			return err
		}
		if err := g.exec(`INSERT INTO identities (network, remote_id, account_id, contact_id, name, handle, avatar) VALUES (?, ?, ?, ?, ?, ?, ?)`,
			c.network, c.remote, g.accounts[c.network], c.id, c.name, c.handle, c.avatar); err != nil {
			return err
		}
		g.contacts = append(g.contacts, c)
		g.byNet[c.network] = append(g.byNet[c.network], c)
		stats.Identities++
		// One in six people is also on a second network (same contact).
		if g.rng.IntN(6) == 0 && len(g.nets) > 1 {
			other := pick()
			if other.ID != nw.ID {
				second := c
				second.network = other.ID
				if phoneNetwork(other.ID) {
					second.remote = c.remote + "9"
					second.handle = c.handle
				} else {
					second.remote = fmt.Sprintf("u%05d-%s", i, other.ID)
				}
				if err := g.exec(`INSERT INTO identities (network, remote_id, account_id, contact_id, name, handle, avatar) VALUES (?, ?, ?, ?, ?, ?, ?)`,
					second.network, second.remote, g.accounts[second.network], c.id, second.name, second.handle, second.avatar); err != nil {
					return err
				}
				g.byNet[second.network] = append(g.byNet[second.network], second)
				stats.Identities++
			}
		}
		stats.Contacts++
	}
	return nil
}

// --- chats -------------------------------------------------------------------

var topics = strings.Fields(`Family Neighbours Football Climbing Book-club Roadtrip Wedding Birthday Office Dev Design Sales Support Parents Cousins Hiking Cooking Board-games
Photography Running Cinema Holiday Landlord School Choir Allotment Sailing Cycling Planning Launch Retro Standup Lunch`)

func (g *gen) makeChats(stats *Stats) ([]*chat, error) {
	chats := make([]*chat, 0, g.size.Chats)
	usedDM := map[string]bool{}
	for i := 0; i < g.size.Chats; i++ {
		nw := g.nets[min(int(float64(len(g.nets))*math.Pow(g.rng.Float64(), 1.6)), len(g.nets)-1)]
		c := &chat{id: fmt.Sprintf("c%05d", i), network: nw.ID, account: g.accounts[nw.ID]}
		c.room = fmt.Sprintf("!%s:atrium.local", c.id[1:])
		pool := g.byNet[nw.ID]
		if len(pool) == 0 {
			nw = g.nets[0]
			c.network, c.account, pool = nw.ID, g.accounts[nw.ID], g.byNet[nw.ID]
		}
		if g.rng.IntN(100) < 75 {
			c.kind = "dm"
			for try := 0; try < 20; try++ {
				p := pool[g.rng.IntN(len(pool))]
				if !usedDM[nw.ID+p.remote] {
					usedDM[nw.ID+p.remote] = true
					c.other, c.title = p.remote, p.name
					c.members = []contact{p}
					break
				}
			}
			if c.other == "" {
				c.kind = "group"
			}
		}
		if c.kind != "dm" {
			c.kind = "group"
			c.title = topics[g.rng.IntN(len(topics))] + " " + g.word()
			for j, n := 0, 3+g.rng.IntN(9); j < n; j++ {
				c.members = append(c.members, pool[g.rng.IntN(len(pool))])
			}
		}
		chats = append(chats, c)
	}
	// Weights: a few chats hold most of the messages.
	weights := make([]float64, len(chats))
	total := 0.0
	order := g.rng.Perm(len(chats))
	for rank, idx := range order {
		weights[idx] = 1 / math.Pow(float64(rank+1), 0.9)
		total += weights[idx]
	}
	left := g.size.Messages
	for i, c := range chats {
		c.n = 2 + int(float64(g.size.Messages-2*len(chats))*weights[i]/total)
		left -= c.n
	}
	// Rounding leftovers go to the busiest chat.
	if left > 0 {
		chats[order[0]].n += left
	}
	stats.Chats = len(chats)
	return chats, nil
}

// --- messages ----------------------------------------------------------------

type slot struct {
	chat int32
	ts   int64
}

func (g *gen) makeMessages(chats []*chat, stats *Stats) error {
	day := int64(24 * time.Hour / time.Millisecond)
	var slots []slot
	for ci, c := range chats {
		// Busy chats are alive now, quiet ones stopped months ago.
		end := g.now - int64(g.rng.ExpFloat64()*20*float64(day))
		if ci%5 == 0 {
			end = g.now - int64(g.rng.Float64()*2*float64(day))
		}
		span := int64(30+g.rng.IntN(1000)) * day
		perMsg := span / int64(c.n)
		whole := g.rng.IntN(10) < 3 // some networks only give whole seconds
		for k := 0; k < c.n; k++ {
			ts := end - perMsg*int64(c.n-1-k) + g.rng.Int64N(max(perMsg, 1))
			ts = min(ts, g.now)
			if whole {
				ts -= ts % 1000
			}
			slots = append(slots, slot{int32(ci), ts})
		}
	}
	// Time order across all chats, like a database filled over the years.
	sort.Slice(slots, func(i, j int) bool { return slots[i].ts < slots[j].ts })

	stmt, err := g.tx.PrepareContext(g.ctx, `INSERT INTO messages (id, chat_id, sender_id, sender_name, is_me, ts, kind, text, attachments,
		reply_to_id, edited_at, deleted, status, extra, thread_root, bookmarked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	rstmt, err := g.tx.PrepareContext(g.ctx, `INSERT INTO reactions (event_id, message_id, chat_id, sender_id, sender_name, is_me, key, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
	if err != nil {
		return err
	}
	defer rstmt.Close()

	lastIDs := make([][]string, len(chats))
	emoji := []string{"👍", "❤️", "😂", "🎉", "🙏", "😮"}
	reactions := 0
	for i, sl := range slots {
		c := chats[sl.chat]
		if sl.ts > c.lastTS {
			c.lastTS = sl.ts
		}
		id := fmt.Sprintf("m%07d", i)
		isMe := g.rng.IntN(10) < 4
		senderID, senderName := "", ""
		if !isMe {
			m := c.members[g.rng.IntN(len(c.members))]
			senderID, senderName = m.remote, m.name
		}
		kind, text, atts, extra := "text", g.sentence(), "[]", ""
		deleted := 0
		switch r := g.rng.IntN(1000); {
		case r < 8:
			kind, text = "system", "Someone joined the group"
		case r < 23:
			deleted, text = 1, ""
		case r < 80 && len(g.photos) > 0:
			p := g.photos[g.rng.IntN(len(g.photos))]
			atts = attachment(p)
			if g.rng.IntN(2) == 0 {
				text = ""
			}

		case r < 110:
			f := g.files[g.rng.IntN(len(g.files))]
			atts = attachment(f)
			text = ""
		case r < 140:
			text += " https://example.org/" + g.word() + "/" + g.word()
			if g.rng.IntN(3) == 0 {
				raw, _ := json.Marshal(map[string]any{"previews": []model.LinkPreview{{URL: "https://example.org/x", Title: g.sentence(), SiteName: "example.org"}}})
				extra = string(raw)
			}
		}
		reply := ""
		if prev := lastIDs[sl.chat]; len(prev) > 0 && g.rng.IntN(100) < 8 {
			reply = prev[g.rng.IntN(len(prev))]
		}
		status := "sent"
		if isMe {
			status = []string{"delivered", "read", "read"}[g.rng.IntN(3)]
		}
		edited := int64(0)
		if g.rng.IntN(200) == 0 && deleted == 0 {
			edited = sl.ts + 60_000
		}
		bookmarked := int64(0)
		if g.rng.IntN(2000) == 0 {
			bookmarked = sl.ts + 1000
		}
		if _, err = stmt.ExecContext(g.ctx, id, c.id, senderID, senderName, b2i(isMe), sl.ts, kind, text, atts, reply, edited, deleted, status, extra, "", bookmarked); err != nil {
			return err
		}
		ids := append(lastIDs[sl.chat], id)
		if len(ids) > 30 {
			ids = ids[len(ids)-30:]
		}
		lastIDs[sl.chat] = ids
		if deleted == 0 && kind != "system" && g.rng.IntN(100) < 5 {
			for j, n := 0, 1+g.rng.IntN(3); j < n; j++ {
				m := c.members[g.rng.IntN(len(c.members))]
				reactions++
				if _, err = rstmt.ExecContext(g.ctx, fmt.Sprintf("e%d", reactions), id, c.id, m.remote, m.name, 0, emoji[g.rng.IntN(len(emoji))], sl.ts+5000); err != nil {
					return err
				}
			}
		}
	}
	stats.Messages = len(slots)
	return nil
}

func attachment(m mediaRef) string {
	raw, _ := json.Marshal([]model.Attachment{{ID: m.id, Kind: m.kind, Mime: m.mime, Name: m.name, Size: m.size, Width: m.w, Height: m.h}})
	return string(raw)
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// finish writes the chats, now that their last activity is known, plus
// labels and the other small tables.
func (g *gen) finish(chats []*chat) error {
	stmt, err := g.tx.PrepareContext(g.ctx, `INSERT INTO chats (id, room_id, account_id, network, kind, title, avatar, other_remote_id,
		unread_count, mentions, last_activity_at, archived, pinned, muted_until, snoozed_until, hidden, low_priority)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	hour := int64(time.Hour / time.Millisecond)
	for i, c := range chats {
		unread, mentions := 0, 0
		if g.rng.IntN(100) < 9 {
			unread = 1 + g.rng.IntN(min(c.n, 40))
			if c.kind == "group" && g.rng.IntN(4) == 0 {
				mentions = 1
			}
		}
		avatar := ""
		if c.kind == "group" && g.rng.IntN(2) == 0 {
			avatar = g.avatars[g.rng.IntN(len(g.avatars))]
		}
		archived := b2i(g.rng.IntN(100) < 15)
		pinned := b2i(i%500 == 7)
		var muted, snoozed any
		if g.rng.IntN(100) < 6 {
			muted = int64(-1)
		}
		if archived == 0 && g.rng.IntN(100) < 2 {
			snoozed = g.now + (1+g.rng.Int64N(72))*hour
		}
		if _, err = stmt.ExecContext(g.ctx, c.id, c.room, c.account, c.network, c.kind, c.title, avatar, c.other,
			unread, mentions, c.lastTS, archived, pinned, muted, snoozed, b2i(g.rng.IntN(100) < 4)); err != nil {
			return err
		}
	}
	labels := []string{"Family", "Work", "Friends", "Clients", "Travel", "Club", "Later", "Money"}
	for i, l := range labels {
		if err = g.exec(`INSERT INTO labels (id, name, color, position) VALUES (?, ?, ?, ?)`, fmt.Sprintf("l%d", i), l, "#E5382B", i); err != nil {
			return err
		}
	}
	for _, c := range chats {
		if g.rng.IntN(10) == 0 {
			if err = g.exec(`INSERT OR IGNORE INTO chat_labels (chat_id, label_id) VALUES (?, ?)`, c.id, fmt.Sprintf("l%d", g.rng.IntN(len(labels)))); err != nil {
				return err
			}
		}
		if c.kind == "group" && g.rng.IntN(3) == 0 {
			m := c.members[0]
			if err = g.exec(`INSERT OR IGNORE INTO receipts (chat_id, person_id, ts) VALUES (?, ?, ?)`, c.id, m.remote, c.lastTS-1000); err != nil {
				return err
			}
		}
	}
	return nil
}
