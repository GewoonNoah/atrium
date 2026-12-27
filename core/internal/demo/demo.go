// Package demo fills an empty store with fictional sample data and simulates
// the networks, so the app can be tried and developed without any account.
package demo

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/IAMichan/atrium/core/internal/calls"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/networks"
	"github.com/IAMichan/atrium/core/internal/richtext"
	"github.com/IAMichan/atrium/core/internal/store"
)

type person struct{ id, name, handle string }

type line struct {
	ago   time.Duration
	from  string // person id, "" = the user
	text  string
	reply int    // 1-based index of an earlier line, 0 = none
	react string // reaction by the other side

	photo, voice, card bool
	file               string // name of a document
	place              *model.Location
	poll               *model.Poll
	votes              map[string][]string // person id -> options
	thread             int                 // 1-based index of the line this answers in a thread
	was                string              // an earlier version of the text
	saved              bool                // bookmarked
	rich               bool                // text with markers: code blocks, bold, italic
	failed             bool                // the network refused it
	fwd                string              // name of who it was forwarded from
	contact            *model.ContactCard  // a shared contact
	once               bool                // can be opened once, on the phone
	call               *model.CallRecord
}

type chat struct {
	network string
	kind    string
	title   string
	other   string
	unread  int
	pinned  bool
	muted   bool
	snooze  time.Duration
	low     bool
	request bool
	labels  []string
	timer   int64
	lines   []line

	account  string // account ID when it is not the default one of the network
	readOnly bool   // only admins can write
	noReact  bool   // reactions are off too
	avatar   bool   // has a group photo

	community string // the community the group is in
}

func (c chat) accountID() string {
	if c.account != "" {
		return c.account
	}
	return accountID(c.network)
}

// crowdTitle is the group with 200 members, to try long member lists.
const crowdTitle = "Street party committee"

var crowd = makeCrowd(200)

func makeCrowd(n int) []person {
	first := []string{"Anouk", "Bram", "Cato", "Daan", "Eva", "Finn", "Gwen", "Hugo", "Isa", "Jelle", "Kim", "Lars", "Mila", "Niels", "Olga", "Pim", "Quinn", "Roos", "Stijn", "Tess"}
	last := []string{"Aalbers", "Brouwer", "Claes", "Dekker", "Evers", "Franken", "Geurts", "Hendriks", "Jacobs", "Kramer"}
	out := make([]person, 0, n)
	for i := range n {
		out = append(out, person{fmt.Sprintf("wa-crowd-%d", i+1), first[i%len(first)] + " " + last[(i/len(first))%len(last)], fmt.Sprintf("+31 6 5551 %04d", i+1)})
	}
	return out
}

var accounts = []struct{ network, name, handle, state, msg string }{
	{"whatsapp", "Alex Morgan", "+31 6 5550 0100", model.StateConnected, ""},
	{"instagram", "Alex Morgan", "@alexmorgan.example", model.StateConnected, ""},
	{"signal", "Alex Morgan", "+31 6 5550 0100", model.StateConnected, ""},
	{"telegram", "Alex Morgan", "@alex_example", model.StateConnected, ""},
	{"slack", "Northwind workspace", "alex@northwind.example", model.StateConnected, ""},
	{"discord", "alexm", "alexm", model.StateConnected, ""},
	{"t3code", "Studio computer", "", model.StateConnected, ""},
	{"linkedin", "Alex Morgan", "alex@example.com", model.StateTransientDisconnect, "No answer from LinkedIn. Atrium keeps trying."},
}

// workAccount is the second WhatsApp account, with its own name.
const workAccount = "a-demo-whatsapp-work"

var people = map[string][]person{
	"whatsapp":  {{"wa-sanne", "Sanne Verhoef", "+31 6 5550 0142"}, {"wa-mum", "Mum", "+31 6 5550 0111"}, {"wa-tom", "Tom Bakker", "+31 6 5550 0123"}, {"wa-lisa", "Lisa de Wit", "+31 6 5550 0177"}},
	"instagram": {{"ig-sanne", "Sanne Verhoef", "@sanne.v"}, {"ig-noor", "Noor Films", "@noorfilms"}, {"ig-halden", "Studio Halden", "@studio.halden"}},
	"telegram":  {{"tg-sanne", "Sanne Verhoef", "@sannev"}, {"tg-jonas", "Jonas Lind", "@jlind"}},
	"signal":    {{"sg-emma", "Emma Clarke", "+44 7700 900142"}, {"sg-ravi", "Ravi Patel", "+44 7700 900177"}},
	"slack":     {{"sl-priya", "Priya Shah", "priya"}, {"sl-ben", "Ben Okafor", "ben"}},
	"discord":   {{"dc-kai", "Kai", "kai.codes"}, {"dc-mo", "Mo", "mo_draws"}},
	"t3code":    {{"t3-claude", "Claude", ""}},
	"linkedin":  {{"li-marta", "Marta Kowalska", "marta-kowalska"}},
}

const (
	min = time.Minute
	hr  = time.Hour
	day = 24 * time.Hour
)

var chats = []chat{
	{network: "whatsapp", kind: "dm", other: "wa-sanne", unread: 2, pinned: true, lines: []line{
		{ago: 2*day + 3*hr, from: "wa-sanne", text: "Are we still on for the lake house weekend?"},
		{ago: 2*day + 2*hr + 50*min, text: "Yes! I booked the train for Friday at 16:10."},
		{ago: 2*day + 2*hr + 44*min, from: "wa-sanne", text: "Perfect, I'll drive up with the bikes then", react: "❤️"},
		{ago: 1*day + 3*hr, from: "wa-sanne", call: &model.CallRecord{Video: true, Result: model.CallAnswered, Seconds: 754}},
		{ago: 3 * hr, from: "wa-sanne", text: "Look how clear the water is already", photo: true},
		{ago: 2*hr + 52*min, from: "wa-sanne", text: "Vinkeveen, north side", place: &model.Location{Lat: 52.2297, Lng: 4.9391, Name: "Vinkeveen, north side"}},
		{ago: 2*hr + 40*min, text: "Wow. Okay, packing my swimming stuff.", reply: 4, react: "😂"},
		{ago: 12 * min, from: "wa-sanne", photo: true},
		{ago: 12*min - 10*time.Second, from: "wa-sanne", photo: true},
		{ago: 12*min - 20*time.Second, from: "wa-sanne", photo: true},
		{ago: 6 * min, from: "wa-sanne", text: "Can you bring the good coffee? They only have instant there"},
		{ago: 5 * min, from: "wa-sanne", text: "And maybe a board game for the evening"},
	}, labels: []string{"weekend"}},
	{network: "instagram", kind: "dm", other: "ig-sanne", lines: []line{
		{ago: 1*day + 5*hr, from: "ig-sanne", text: "This place is 10 minutes from the house https://example.com/bakery", card: true, saved: true},
		{ago: 1*day + 4*hr, text: "Saturday breakfast sorted"},
	}},
	{network: "slack", kind: "group", title: "design-review", unread: 4, lines: []line{
		{ago: 5 * hr, from: "sl-priya", text: "New onboarding flow is up, three screens instead of seven.", was: "New onboarding flow is up, four screens instead of seven."},
		{ago: 4*hr + 30*min, from: "sl-ben", text: "Love it. Can we drop the second step completely?"},
		{ago: 4 * hr, text: "Agreed, the workspace name can come from the invite."},
		{ago: 3*hr + 50*min, from: "sl-ben", text: "Good point. And the avatar step?", thread: 3},
		{ago: 3*hr + 41*min, from: "sl-priya", text: "Moved to the profile page, nobody missed it in the test.", thread: 3},
		{ago: 50 * min, from: "sl-priya", text: "Done. I also tightened the empty states."},
		{ago: 48 * min, from: "sl-priya", text: "Feedback before 15:00 would be great, then I'll hand it over."},
		{ago: 31 * min, from: "sl-ben", text: "Looks good to me 👍"},
		{ago: 18 * min, from: "sl-priya", text: "@alex any last thoughts?"},
	}, labels: []string{"work"}},
	{network: "whatsapp", kind: "group", title: "Sunday football", community: "Riverside Sports Club", unread: 11, muted: true, avatar: true, lines: []line{
		{ago: 7 * hr, from: "wa-tom", text: "Who's in for Sunday 10:00?"},
		{ago: 6*hr + 50*min, from: "wa-lisa", text: "Me! And I can bring one extra"},
		{ago: 6 * hr, text: "In 🙋"},
		{ago: 1*hr + 10*min, from: "wa-tom", text: "That makes nine, one more and we have two teams"},
		{ago: 55 * min, from: "wa-tom", text: "Drinks after?", poll: &model.Poll{Question: "Drinks after?", MaxChoices: 1, Options: []model.PollOption{
			{ID: "o1", Text: "Yes, at the clubhouse"}, {ID: "o2", Text: "Yes, in town"}, {ID: "o3", Text: "Next time"},
		}}, votes: map[string][]string{"wa-tom": {"o1"}, "wa-lisa": {"o2"}, "wa-sanne": {"o1"}}},
	}, labels: []string{"weekend"}},
	{network: "signal", kind: "dm", other: "sg-emma", lines: []line{
		{ago: 9 * hr, from: "sg-emma", text: "The contract is signed, sending you the scan tonight."},
		{ago: 8*hr + 50*min, from: "sg-emma", file: "Contract signed.pdf"},
		{ago: 8*hr + 30*min, text: "Great news, thank you for pushing it through!", react: "🎉"},
		{ago: 7*hr + 10*min, from: "sg-emma", voice: true},
	}, labels: []string{"work"}, timer: 7 * 24 * 3600},
	{network: "telegram", kind: "dm", other: "tg-jonas", unread: 1, lines: []line{
		{ago: 1*day + 8*hr, text: "Did the new sensor arrive?"},
		{ago: 1*day + 7*hr, call: &model.CallRecord{Result: model.CallMissed}},
		{ago: 1*day + 6*hr, from: "tg-jonas", call: &model.CallRecord{Result: model.CallAnswered, Seconds: 3905}},
		{ago: 10 * hr, from: "tg-jonas", text: "Yes, soldering it tonight. First readings look stable."},
	}},
	{network: "whatsapp", kind: "dm", other: "wa-mum", lines: []line{
		{ago: 1*day + 2*hr, from: "wa-mum", text: "Dinner on Wednesday? Your sister is coming too"},
		{ago: 1*day + 1*hr, text: "Lovely, I'll bring dessert"},
		{ago: 1*day + 55*min, from: "wa-mum", once: true},
		{ago: 1*day + 52*min, once: true},
		{ago: 1*day + 50*min, from: "wa-mum", text: "😘"},
		{ago: 9 * hr, from: "wa-mum", call: &model.CallRecord{Result: model.CallMissed}},
		{ago: 8*hr + 30*min, call: &model.CallRecord{Result: model.CallAnswered, Seconds: 221}},
	}},
	{network: "linkedin", kind: "dm", other: "li-marta", lines: []line{
		{ago: 2 * day, from: "li-marta", text: "Thanks for connecting! Your talk on local-first software was excellent. Are the slides public?"},
	}},
	{network: "instagram", kind: "dm", other: "ig-halden", unread: 1, request: true, lines: []line{
		{ago: 20 * hr, from: "ig-halden", text: "Hi Alex! We loved your lake photos. Would you be open to an exhibition in spring?"},
	}},
	{network: "instagram", kind: "dm", other: "ig-noor", lines: []line{
		{ago: 3 * day, from: "ig-noor", text: "The premiere is on the 14th, I put you on the list +1"},
		{ago: 3*day - 20*min, text: "Wouldn't miss it"},
	}},
	{network: "slack", kind: "dm", other: "sl-ben", lines: []line{
		{ago: 4 * day, from: "sl-ben", text: "Build times are down to 40 seconds after your change"},
		{ago: 4*day - 5*min, text: "Finally! Coffee's on you"},
	}},
	{network: "telegram", kind: "group", title: "Neighbourhood swap", unread: 3, low: true, lines: []line{
		{ago: 14 * hr, from: "tg-jonas", text: "Free to a good home: two bookcases, white, 80 cm"},
		{ago: 12 * hr, from: "tg-jonas", text: "One is gone, one left"},
		{ago: 11 * hr, from: "tg-jonas", text: "Pick up before Saturday please"},
	}},
	{network: "whatsapp", kind: "dm", other: "wa-tom", lines: []line{
		{ago: 50 * hr, from: "wa-tom", fwd: "Lisa de Wit", text: "Parking at the clubhouse is closed on Sunday, use the side street."},
		{ago: 49 * hr, from: "wa-tom", text: "Nina has the key to the clubhouse", contact: &model.ContactCard{Name: "Nina Roos", Org: "Clubhouse", Phones: []model.ContactPhone{{Number: "+31 6 5550 0188", Label: "Mobile", Digits: "31655500188"}}, Emails: []string{"nina@example.com"}}},
		{ago: 48 * hr, text: "Thanks! To run the scoreboard locally:\n```\nbun install\nbun run dev\n```\nThen **open** the page and _tell me_ what you see. Use `--port 4000` if 3000 is taken.", rich: true},
		{ago: 47*hr + 30*min, from: "wa-tom", call: &model.CallRecord{Video: true, Result: model.CallMissed}},
		{ago: 47 * hr, text: "Can you also send the lineup for Sunday?", failed: true},
	}},
	// As on WhatsApp, the announcements have the name of the community.
	{network: "whatsapp", kind: "group", title: "Riverside Sports Club", community: "Riverside Sports Club", readOnly: true, lines: []line{
		{ago: 30 * hr, from: "wa-tom", text: "Season starts on 7 April. Fees are due before the first match."},
		{ago: 29 * hr, from: "wa-lisa", text: "The new kit arrives next week.", react: "👍"},
	}},
	{network: "telegram", kind: "channel", title: "Atrium news", readOnly: true, noReact: true, lines: []line{
		{ago: 3 * day, from: "tg-jonas", text: "Release notes for this week: faster search and a calmer inbox."},
		{ago: 2 * day, from: "tg-jonas", text: "Next week: group photos and shared contacts."},
	}},
	{network: "whatsapp", kind: "group", title: crowdTitle, lines: []line{
		{ago: 26 * hr, from: "wa-tom", text: "Permit for the street is approved!"},
		{ago: 25 * hr, from: "wa-lisa", text: "Great. Who takes care of the tables?"},
		{ago: 24 * hr, text: "I can ask the school."},
	}},
	{network: "whatsapp", kind: "dm", other: "wa-lisa", account: workAccount, lines: []line{
		{ago: 6 * day, from: "wa-lisa", text: "Invoice 2041 is paid."},
		{ago: 6*day - 5*min, text: "Thank you, Lisa."},
	}},
	{network: "discord", kind: "dm", other: "dc-kai", lines: []line{
		{ago: 31 * hr, from: "dc-kai", text: "Want to join the jam this weekend? Theme drops on Friday"},
		{ago: 30 * hr, text: "Yes! I'll do the sound again"},
	}},
	{network: "discord", kind: "group", title: "#general · Indie game jam", unread: 2, low: true, lines: []line{
		{ago: 9 * hr, from: "dc-mo", text: "Sign-ups are open until Thursday"},
		{ago: 8 * hr, from: "dc-kai", text: "Team of three over here, looking for an artist"},
	}},
	{network: "signal", kind: "group", title: "Book club", snooze: 20 * hr, lines: []line{
		{ago: 5 * day, from: "sg-ravi", text: "Next up: something short, we never finish the long ones"},
		{ago: 5*day - 1*hr, from: "sg-emma", text: "Voting closes on Friday"},
	}},
	{network: "whatsapp", kind: model.KindStatus, title: "Status updates", readOnly: true, lines: []line{
		{ago: 21 * hr, from: "wa-mum", text: "First tulips of the year"},
		{ago: 7 * hr, from: "wa-tom", text: "Training moved to 19:30, bring a light"},
		{ago: 5 * hr, from: "wa-lisa", text: "Golden hour", photo: true},
		{ago: 4*hr + 40*min, from: "wa-lisa", text: "Worth the climb"},
		{ago: 40 * min, from: "wa-sanne", photo: true},
		{ago: 38 * min, from: "wa-sanne", text: "Packing for the lake house"},
	}},
	{network: "t3code", kind: "group", title: codePlans, lines: []line{
		{ago: 27 * hr, text: "Make a plan so the notes also work without internet"},
		{ago: 26*hr + 40*min, from: "t3-claude", text: "Here is the plan. It takes three steps.", rich: true},
	}},
	{network: "t3code", kind: "group", title: codeStops, lines: []line{
		{ago: 25 * hr, text: "Bring all packages up to date"},
		{ago: 24*hr + 50*min, from: "t3-claude", text: "Two packages are behind. I want to install the new versions now."},
	}},
	{network: "t3code", kind: "group", title: codeAsks, lines: []line{
		{ago: 24*hr + 30*min, text: "The photo wall is slow on a phone. Can you find out why?"},
		{ago: 24*hr + 20*min, from: "t3-claude", text: "The photos are sent in **full size**. I can make small ones in `src/photos.ts`.", rich: true},
	}},
}

// Sim implements the API backend on top of the seeded store.
type Sim struct {
	store *store.Store
	media *media.Store
	seq   atomic.Int64
	faces map[string]string // name -> picture
	ctx   context.Context
	// groups holds the members of groups that were changed, per chat ID.
	groups sync.Map
	// admins has who was made admin or not, by "chat/person"; links has the invite links.
	admins, links sync.Map
	// statuses has what colleagues see, by account ID.
	statuses sync.Map
	// answered has the groups whose request to join was answered.
	answered sync.Map
	// packs says which sticker packs were added, by link.
	packs sync.Map
	// history counts per chat ID how often older messages were asked for.
	history sync.Map
	spaces  *demoSpaces
	coders  coders
	calls   *calls.Book
	// Faster makes people answer this many times faster, for tests. Zero is the normal pace.
	Faster int
}

func accountID(network string) string { return "a-demo-" + network }

// New seeds the store and returns the simulator. ctx bounds its timers.
func New(ctx context.Context, st *store.Store, md *media.Store) (*Sim, error) {
	s := &Sim{store: st, media: md, ctx: ctx, spaces: newSpaces(), coders: coders{byChat: map[string]*model.Coder{}}, calls: calls.NewBook(st.Emit)}
	faces := map[string]string{}
	for name := range looks {
		id, err := s.portrait(ctx, name)
		if err != nil {
			return nil, err
		}
		faces[name] = id
	}
	s.faces = faces
	for _, a := range accounts {
		msg := a.msg
		if _, err := st.UpsertAccount(ctx, accountID(a.network), store.AccountPatch{
			Network: a.network, DisplayName: a.name, Handle: a.handle, State: a.state, StateMessage: &msg, AvatarID: faces[a.name],
		}); err != nil {
			return nil, err
		}
		st.TouchAccount(ctx, accountID(a.network))
	}
	if _, err := st.UpsertAccount(ctx, workAccount, store.AccountPatch{
		Network: "whatsapp", DisplayName: "Alex Morgan", Handle: "+31 6 5550 0900", State: model.StateConnected, AvatarID: faces["Alex Morgan"],
	}); err != nil {
		return nil, err
	}
	st.TouchAccount(ctx, workAccount)
	for id, name := range map[string]string{accountID("whatsapp"): "Personal", workAccount: "Work"} {
		if _, err := st.SetAccountName(ctx, id, name); err != nil {
			return nil, err
		}
	}
	names := map[string]string{}
	for network, ps := range people {
		for _, p := range ps {
			names[p.id] = p.name
			if _, err := st.UpsertIdentity(ctx, store.IdentityInput{
				Network: network, RemoteID: p.id, AccountID: accountID(network), Name: p.name, Handle: p.handle, AvatarID: faces[p.name],
			}); err != nil {
				return nil, err
			}
		}
	}
	for _, p := range people["whatsapp"] {
		if _, err := st.UpsertIdentity(ctx, store.IdentityInput{
			Network: "whatsapp", RemoteID: p.id, AccountID: workAccount, Name: p.name, Handle: p.handle, AvatarID: faces[p.name],
		}); err != nil {
			return nil, err
		}
	}
	// One contact is already merged; the same person on Telegram is left as
	// a merge suggestion.
	if _, err := st.MergeContacts(ctx, []string{
		st.LookupContact(ctx, "whatsapp", "wa-sanne"), st.LookupContact(ctx, "instagram", "ig-sanne"),
	}); err != nil {
		return nil, err
	}
	for i, l := range []model.Label{
		{ID: "work", Name: "Work", Color: "#0EA5E9", Icon: "briefcase"},
		{ID: "weekend", Name: "Weekend", Color: "#16A34A", Icon: "sun"},
	} {
		l.Position = i
		if _, err := st.SaveLabel(ctx, l); err != nil {
			return nil, err
		}
	}
	for i, c := range chats {
		if err := s.seedChat(ctx, i, c, names); err != nil {
			return nil, fmt.Errorf("seed chat %d: %w", i, err)
		}
	}
	if ch, err := st.ChatWithPerson(ctx, accountID("linkedin"), "li-marta"); err == nil {
		if _, err = st.SaveReminder(ctx, model.Reminder{ID: "demo", ChatID: ch.ID, Note: "Send the slides", At: time.Now().Add(26 * hr).UnixMilli()}); err != nil {
			return nil, err
		}
	}
	s.startBurst()
	return s, nil
}

func (s *Sim) seedChat(ctx context.Context, i int, c chat, names map[string]string) error {
	room := fmt.Sprintf("!demo.%d:demo", i)
	communityID := ""
	if c.community != "" {
		space, err := s.store.ResolveChat(ctx, "!demo."+strings.ReplaceAll(c.community, " ", "-")+":demo", store.ChatMeta{
			AccountID: c.accountID(), Network: c.network, Kind: "space", Title: c.community,
		})
		if err != nil {
			return err
		}
		communityID = space.ID
	}
	meta := store.ChatMeta{
		AccountID: c.accountID(), Network: c.network, Kind: c.kind, Title: c.title, OtherRemoteID: c.other,
		Request: c.request, Disappearing: c.timer, ReadOnly: c.readOnly, Community: c.community, CommunityID: communityID,
	}
	if c.avatar {
		pic, err := s.photo(ctx)
		if err != nil {
			return err
		}
		meta.AvatarID = pic[0].ID
	}
	caps := capsOf(c.network, c.kind)
	if c.noReact {
		caps.React = false
	}
	meta.Caps = &caps
	ch, err := s.store.ResolveChat(ctx, room, meta)
	if err != nil {
		return err
	}
	if c.network == "t3code" {
		s.seedCoder(ch)
	}
	now := time.Now()
	ids := make([]string, len(c.lines))
	for j, l := range c.lines {
		ids[j] = s.nextID()
		n := store.NewMessage{
			ID: ids[j], ChatID: ch.ID, SenderID: l.from, SenderName: names[l.from], IsMe: l.from == "",
			Timestamp: now.Add(-l.ago).UnixMilli(), Text: l.text, Status: model.StatusRead,
			CountUnread: l.from != "" && j >= len(c.lines)-c.unread,
		}
		if l.reply > 0 {
			n.ReplyToID = ids[l.reply-1]
		}
		if l.thread > 0 {
			n.ThreadRoot = ids[l.thread-1]
		}
		if l.was != "" {
			n.Text = l.was
		}
		if l.rich {
			n.Text, n.HTML = richtext.Format(l.text, nil, false)
		}
		if l.failed {
			n.Status = model.StatusFailed
		}
		if l.fwd != "" {
			n.Forwarded = &model.Forwarded{From: l.fwd}
		}
		if l.contact != nil {
			n.SetContacts([]model.ContactCard{*l.contact})
		}
		if l.call != nil {
			n.SetCall(*l.call)
		}
		switch {
		case l.once:
			n.Kind, n.Text = model.KindViewOnce, model.ViewOnceText
		case l.photo:
			n.Kind = "media"
			n.Attachments, err = s.photo(ctx)
		case l.voice:
			n.Kind = "media"
			n.Attachments, err = s.voiceNote(ctx)
		case l.file != "":
			n.Kind = "media"
			n.Attachments, err = s.document(ctx, l.file, "Contract")
		case l.place != nil:
			n.Kind, n.Location = "location", l.place
		case l.poll != nil:
			n.Kind, n.Poll = "poll", l.poll
		case l.card:
			var pic []model.Attachment
			if pic, err = s.photo(ctx); err == nil {
				n.Previews = []model.LinkPreview{{
					URL: "https://example.com/bakery", Title: "The Lakeside Bakery", SiteName: "example.com",
					Description: "Sourdough, cinnamon buns and a terrace on the water. Open from 7:00.",
					ImageURL:    model.MediaURL(pic[0].ID), Width: pic[0].Width, Height: pic[0].Height,
				}}
			}
		}
		if err != nil {
			return err
		}
		if _, err = s.store.InsertMessage(ctx, n); err != nil {
			return err
		}
		voted := n.Timestamp
		for who, answers := range l.votes {
			voted += 4 * 60_000
			if _, err = s.store.SetPollVote(ctx, ids[j], who, names[who], false, answers, voted); err != nil {
				return err
			}
		}
		if l.was != "" {
			if _, err = s.store.EditMessage(ctx, ids[j], l.text, "", n.Timestamp+90_000); err != nil {
				return err
			}
		}
		if l.saved {
			if _, err = s.store.SetBookmark(ctx, ids[j], true); err != nil {
				return err
			}
		}
		if l.react != "" {
			if _, err = s.store.AddReaction(ctx, s.nextID(), ids[j], "someone", "Sanne", l.from != "", l.react, n.Timestamp+30_000); err != nil {
				return err
			}
		}
	}
	if len(c.labels) > 0 {
		if _, err = s.store.SetChatLabels(ctx, ch.ID, c.labels); err != nil {
			return err
		}
	}
	readers := people[c.network]
	if c.kind == "dm" {
		readers = []person{{id: c.other}}
	}
	if c.title == crowdTitle {
		if err = s.crowdAnswers(ctx, ch.ID, ids[len(ids)-1], now.Add(-c.lines[len(c.lines)-1].ago)); err != nil {
			return err
		}
	} else if c.kind != model.KindStatus {
		for i, m := range readers {
			for _, l := range c.lines[:max(1, len(c.lines)-i)] {
				at := now.Add(-l.ago)
				if err = s.store.SetReceipt(ctx, ch.ID, m.id, at.UnixMilli(), at.Add(time.Duration(i+1)*time.Minute).UnixMilli()); err != nil {
					return err
				}
			}
		}
	}
	p := store.ChatPatch{Pinned: &c.pinned, LowPriority: &c.low}
	if c.muted {
		forever := int64(-1)
		p.MutedUntil = &forever
	}
	if c.snooze > 0 {
		until := now.Add(c.snooze).UnixMilli()
		p.SnoozedUntil = &until
	}
	_, err = s.store.PatchChat(ctx, ch.ID, p)
	return err
}

// crowdAnswers lets most of the big group read the last message and some react, to try long lists.
func (s *Sim) crowdAnswers(ctx context.Context, chatID, messageID string, at time.Time) error {
	if err := s.store.FollowDeliveries(ctx, accountID("whatsapp"), 0, 1); err != nil {
		return err
	}
	keys := []string{"❤️", "👍", "❤️", "😂", "❤️", "🙌"}
	for i, p := range crowd {
		if _, err := s.store.UpsertIdentity(ctx, store.IdentityInput{
			Network: "whatsapp", RemoteID: p.id, AccountID: accountID("whatsapp"), Name: p.name, Handle: p.handle,
		}); err != nil {
			return err
		}
		if i%16 == 15 {
			continue // not delivered yet
		}
		if err := s.store.SetDelivered(ctx, messageID, p.id, at.Add(time.Duration(i+1)*time.Second).UnixMilli()); err != nil {
			return err
		}
		if i%8 == 7 {
			continue
		}
		read := at.Add(time.Duration(i+1) * 5 * time.Minute)
		if err := s.store.SetReceipt(ctx, chatID, p.id, at.UnixMilli(), read.UnixMilli()); err != nil {
			return err
		}
		if i%4 == 0 {
			if _, err := s.store.AddReaction(ctx, s.nextID(), messageID, p.id, p.name, false, keys[i/4%len(keys)], read.UnixMilli()); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Sim) nextID() string { return fmt.Sprintf("mdemo%d", s.seq.Add(1)) }

const lakeWidth, lakeHeight = 960, 600

// lake draws a small landscape, so no image files need to be shipped.
func lake() ([]byte, error) {
	const w, h = lakeWidth, lakeHeight
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	mix := func(a, b color.RGBA, t float64) color.RGBA {
		f := func(x, y uint8) uint8 { return uint8(float64(x) + (float64(y)-float64(x))*t) }
		return color.RGBA{f(a.R, b.R), f(a.G, b.G), f(a.B, b.B), 255}
	}
	hill := func(x, base, height, center, width float64) float64 {
		d := (x - center) / width
		return base - height/(1+d*d)
	}
	for x := range w {
		fx := float64(x)
		far := hill(fx, 330, 150, 260, 170)
		if v := hill(fx, 330, 190, 700, 210); v < far {
			far = v
		}
		near := hill(fx, 345, 60, 480, 260)
		for y := range h {
			fy := float64(y)
			var c color.RGBA
			switch {
			case fy > 350:
				c = mix(color.RGBA{120, 178, 190, 255}, color.RGBA{24, 84, 110, 255}, (fy-350)/250)
				if (y/3+x/90)%9 == 0 {
					c = mix(c, color.RGBA{255, 255, 255, 255}, 0.10)
				}
			case fy > near:
				c = mix(color.RGBA{58, 104, 88, 255}, color.RGBA{38, 76, 66, 255}, (fy-near)/80)
			case fy > far:
				c = mix(color.RGBA{128, 156, 176, 255}, color.RGBA{170, 190, 196, 255}, (fy-far)/190)
			default:
				c = mix(color.RGBA{126, 178, 222, 255}, color.RGBA{250, 224, 196, 255}, fy/330)
			}
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 88})
	return buf.Bytes(), err
}

// photo stores the landscape as a photo of a message.
func (s *Sim) photo(ctx context.Context) ([]model.Attachment, error) {
	buf, err := drawn("lake.jpg", lake)
	if err != nil {
		return nil, err
	}
	id, size, err := s.media.Put(buf)
	if err != nil {
		return nil, err
	}
	if err = s.store.PutMediaMeta(ctx, store.MediaMeta{ID: id, Mime: "image/jpeg", Name: "lake.jpg", Size: size}); err != nil {
		return nil, err
	}
	return []model.Attachment{{ID: id, Kind: "image", Mime: "image/jpeg", Name: "lake.jpg", Size: size, Width: lakeWidth, Height: lakeHeight}}, nil
}

// --- backend --------------------------------------------------------------

var errNoLogin = errors.New("this is the demo, so connecting accounts is turned off")

// Networks lists the catalogue; WhatsApp is shown as available.
func (s *Sim) Networks() []model.Network {
	out := make([]model.Network, 0, len(networks.Catalogue))
	for _, n := range networks.Catalogue {
		net := model.Network{ID: n.ID, Name: n.Name, Letter: n.Letter, Color: n.Color, Status: "planned", LoginFlows: []model.LoginFlow{}}
		if n.ID == "whatsapp" {
			net.Status = "available"
			net.LoginFlows = append(net.LoginFlows, model.LoginFlow{ID: "qr", Name: "QR code", Description: "Scan a code with your phone"})
		}
		out = append(out, net)
	}
	return out
}

func (s *Sim) StartLogin(context.Context, string, string, string) (*model.LoginStep, error) {
	return nil, errNoLogin
}

func (s *Sim) SubmitLogin(context.Context, string, model.LoginSubmit) (*model.LoginStep, error) {
	return nil, errNoLogin
}

func (s *Sim) WaitLogin(context.Context, string, string) (*model.LoginStep, error) {
	return nil, errNoLogin
}

func (s *Sim) CancelLogin(string) {}

func (s *Sim) after(d time.Duration, fn func(ctx context.Context)) {
	time.AfterFunc(d/time.Duration(max(s.Faster, 1)), func() {
		if s.ctx.Err() == nil {
			fn(s.ctx)
		}
	})
}

// Reconnect pretends the network answers again after a moment.
func (s *Sim) Reconnect(ctx context.Context, id string) error {
	acc, err := s.store.GetAccount(ctx, id)
	if err != nil {
		return err
	}
	set := func(ctx context.Context, state string) {
		msg := ""
		_, _ = s.store.UpsertAccount(ctx, id, store.AccountPatch{Network: acc.Network, State: state, StateMessage: &msg})
	}
	set(ctx, model.StateConnecting)
	s.after(1500*time.Millisecond, func(ctx context.Context) {
		s.store.TouchAccount(ctx, id)
		set(ctx, model.StateConnected)
	})
	return nil
}

func (s *Sim) Logout(ctx context.Context, id string) error { return s.store.DeleteAccount(ctx, id) }

func (s *Sim) send(ctx context.Context, ch *model.Chat, out model.Outgoing, n store.NewMessage) (*model.Message, error) {
	if out.TxnID != "" {
		if old, err := s.store.FindByTxnID(ctx, ch.ID, out.TxnID); err == nil {
			return old, nil
		}
	}
	n.ReplyToID, n.ThreadRoot, n.ClientTxnID = out.ReplyTo, out.ThreadRoot, out.TxnID
	n.ID, n.ChatID, n.IsMe, n.SenderName, n.Status = s.nextID(), ch.ID, true, "You", model.StatusPending
	msg, err := s.store.InsertMessage(ctx, n)
	if err != nil {
		return nil, err
	}
	for i, st := range []string{model.StatusSent, model.StatusDelivered, model.StatusRead} {
		s.after(time.Duration(300+900*i)*time.Millisecond, func(ctx context.Context) {
			_, _ = s.store.SetMessageStatus(ctx, n.ID, st, "")
			if st == model.StatusDelivered && ch.Kind == "group" && ch.Network == "whatsapp" {
				for j, p := range s.members(ch) {
					if j%3 != 2 {
						_ = s.store.SetDelivered(ctx, n.ID, p.id, time.Now().UnixMilli())
					}
				}
			}
			if st == model.StatusRead && ch.Kind == "dm" {
				_ = s.store.SetReceipt(ctx, ch.ID, ch.OtherRemoteID, msg.Timestamp, time.Now().UnixMilli())
			}
		})
	}
	if ch.Capabilities.Call && strings.Contains(strings.ToLower(n.Text), "call me") {
		s.after(2500*time.Millisecond, func(context.Context) { s.ring(ch, strings.Contains(strings.ToLower(n.Text), "video")) })
		return msg, nil
	}
	if ch.Network == "t3code" {
		s.toCoder(ch, n.ID, n.Text)
		return msg, nil
	}
	if ch.Kind == "dm" && !ch.Blocked {
		typing := func(on bool) {
			s.store.Emit("typing", map[string]any{"chat_id": ch.ID, "sender_name": ch.Title, "typing": on})
		}
		s.after(2500*time.Millisecond, func(context.Context) { typing(true) })
		s.after(4500*time.Millisecond, func(ctx context.Context) {
			typing(false)
			_, _ = s.store.InsertMessage(ctx, store.NewMessage{
				ID: s.nextID(), ChatID: ch.ID, SenderID: ch.OtherRemoteID, SenderName: ch.Title,
				Text: "Sounds good! (This is an automatic demo reply.)", CountUnread: true,
			})
		})
	}
	return msg, nil
}

func (s *Sim) SendText(ctx context.Context, ch *model.Chat, out model.Outgoing) (*model.Message, error) {
	var links []richtext.Mention
	for _, m := range richtext.Mentions(out.Text, out.Mentions) {
		links = append(links, richtext.Mention{Name: m.Name, Link: "https://matrix.to/#/@" + m.PersonID + ":demo"})
	}
	plain, html := richtext.Format(out.Text, links, ch.Capabilities.Spoilers)
	return s.send(ctx, ch, out, store.NewMessage{Text: plain, HTML: html})
}

func (s *Sim) Edit(ctx context.Context, ch *model.Chat, msg *model.Message, text string) error {
	plain, html := richtext.Format(text, nil, ch.Capabilities.Spoilers)
	_, err := s.store.EditMessage(ctx, msg.ID, plain, html, 0)
	return err
}

func (s *Sim) Delete(ctx context.Context, _ *model.Chat, msg *model.Message) error {
	_, err := s.store.MarkMessageDeleted(ctx, msg.ID)
	return err
}

func (s *Sim) React(ctx context.Context, _ *model.Chat, msg *model.Message, key string) error {
	if _, err := s.store.FindOwnReaction(ctx, msg.ID, key); err == nil {
		return nil
	}
	_, err := s.store.AddReaction(ctx, s.nextID(), msg.ID, "", "You", true, key, 0)
	return err
}

func (s *Sim) Unreact(ctx context.Context, _ *model.Chat, msg *model.Message, key string) error {
	evt, err := s.store.FindOwnReaction(ctx, msg.ID, key)
	if errors.Is(err, store.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = s.store.RemoveReaction(ctx, evt)
	return err
}

// strangers can be found in the demo, but have no chat yet.
var strangers = map[string][]person{
	"whatsapp": {{"wa-nina", "Nina Roos", "+31 6 5550 0188"}, {"wa-omar", "Omar Haddad", "+31 6 5550 0119"}},
	"telegram": {{"tg-iris", "Iris Vos", "@irisvos"}},
}

func (s *Sim) directory(accountID string) []person {
	return slices.Concat(people[network(accountID)], strangers[network(accountID)])
}

func (s *Sim) person(ctx context.Context, accountID string, p person) model.Person {
	out := model.Person{ID: p.id, Name: p.name, Handle: p.handle, AvatarURL: model.MediaURL(s.faces[p.name])}
	if ch, err := s.store.ChatWithPerson(ctx, accountID, p.id); err == nil {
		out.ChatID, out.ContactID = ch.ID, ch.ContactID
	}
	return out
}

func (s *Sim) AccountPeople(ctx context.Context, accountID string) ([]model.Person, error) {
	out := []model.Person{}
	for _, p := range s.directory(accountID) {
		out = append(out, s.person(ctx, accountID, p))
	}
	return out, nil
}

func (s *Sim) FindPerson(ctx context.Context, accountID, identifier string) (*model.Person, error) {
	plain := strings.NewReplacer(" ", "", "@", "", "-", "")
	for _, p := range s.directory(accountID) {
		if strings.EqualFold(plain.Replace(p.handle), plain.Replace(identifier)) {
			found := s.person(ctx, accountID, p)
			return &found, nil
		}
	}
	return nil, store.ErrNotFound
}

func (s *Sim) StartChat(ctx context.Context, accountID, personID string) (*model.Chat, error) {
	if ch, err := s.store.ChatWithPerson(ctx, accountID, personID); err == nil {
		return ch, nil
	}
	for _, p := range s.directory(accountID) {
		if p.id != personID {
			continue
		}
		if _, err := s.store.UpsertIdentity(ctx, store.IdentityInput{
			Network: network(accountID), RemoteID: p.id, AccountID: accountID, Name: p.name, Handle: p.handle, AvatarID: s.faces[p.name],
		}); err != nil {
			return nil, err
		}
		return s.resolve(ctx, "!demo."+p.id+":demo", store.ChatMeta{
			AccountID: accountID, Network: network(accountID), Kind: "dm", OtherRemoteID: p.id,
		})
	}
	return nil, store.ErrNotFound
}

func (s *Sim) isAdmin(ch *model.Chat, personID string, first bool) bool {
	if v, ok := s.admins.Load(ch.ID + "/" + personID); ok {
		return v.(bool)
	}
	return first
}

func (s *Sim) Members(_ context.Context, ch *model.Chat) ([]model.Person, error) {
	out := []model.Person{{ID: "me", Name: "You", IsMe: true, Admin: ch.Capabilities.SetAdmins, AvatarURL: model.MediaURL(s.faces["Alex Morgan"])}}
	for i, p := range s.members(ch) {
		out = append(out, model.Person{ID: p.id, Name: p.name, Handle: p.handle, Admin: s.isAdmin(ch, p.id, i == 0), AvatarURL: model.MediaURL(s.faces[p.name])})
	}
	model.SortMembers(out)
	return out, nil
}

func (s *Sim) MarkRead(context.Context, *model.Chat) error      { return nil }
func (s *Sim) Typing(context.Context, *model.Chat, bool) error  { return nil }
func (s *Sim) Viewing(context.Context, *model.Chat, bool) error { return nil }
