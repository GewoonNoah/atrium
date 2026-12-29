package bridges

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"sync"
	"time"

	"go.mau.fi/mautrix-meta/pkg/messagix/graphql"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/mautrix-whatsapp/pkg/waid"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2/networkid"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// Telling the networks that the user looked at status updates, so they are seen in their own apps too
// and who posted them can see it. The user can keep that private (Manager.TellsStories).
//
// WhatsApp takes a receipt with every update of a person at once. Instagram wants a request for each
// story. It keeps one time for each person, so of what was seen at the same moment only the newest
// goes, one after the other: "Mark all as seen" must not look like a robot.

const (
	storySeenWait = 30 * time.Second
	// storySeenMutation is the request of the website of Instagram.
	storySeenMutation = "PolarisAPIReelSeenMutation"
)

// storySeenPause is the least time between two stories that Instagram hears about.
var storySeenPause = 2 * time.Second

func init() {
	graphql.GraphQLDocs[storySeenMutation] = graphql.GraphQLDoc{
		DocID: "36133297086317984", FriendlyName: storySeenMutation, NoRetry: true,
	}
}

// storyLooks is what Instagram still has to hear, by account. An account that is in here has a sender
// running.
type storyLooks struct {
	looksMu sync.Mutex
	looks   map[string][]store.StatusPost
}

// TellSeen tells the networks that the user looked at these updates, when others may know.
func (m *Manager) TellSeen(ctx context.Context, posts []store.StatusPost) {
	if m.TellsStories == nil || !m.TellsStories(ctx) {
		return
	}
	byAccount := map[string][]store.StatusPost{}
	for _, p := range posts {
		byAccount[p.AccountID] = append(byAccount[p.AccountID], p)
	}
	for account, list := range byAccount {
		switch list[0].Network {
		case "whatsapp":
			go m.tellWhatsAppSeen(account, list)
		case "instagram":
			m.queueStoryLooks(account, newestOfEach(list))
		}
	}
}

// newestOfEach keeps the last update of each person. The updates of one person are in order.
func newestOfEach(posts []store.StatusPost) (out []store.StatusPost) {
	for _, p := range posts {
		if i := slices.IndexFunc(out, func(o store.StatusPost) bool { return o.SenderID == p.SenderID }); i >= 0 {
			out[i] = p
		} else {
			out = append(out, p)
		}
	}
	return out
}

func (m *Manager) tellWhatsAppSeen(account string, posts []store.StatusPost) {
	ctx, cancel := context.WithTimeout(m.ctx, asideTimeout)
	defer cancel()
	nb, ul, err := m.connectedLogin(ctx, account)
	if err != nil {
		m.log.Warn().Err(err).Msg("Could not tell WhatsApp that status updates were seen")
		return
	}
	wa, ok := ul.Client.(*whatsapp.WhatsAppClient)
	if !ok || wa.Client == nil {
		return
	}
	var names []networkid.MessageID
	for _, p := range posts {
		msg, err := nb.br.DB.Message.GetPartByMXID(ctx, EventIDFromMessage(p.MessageID))
		if err == nil && msg != nil {
			names = append(names, msg.ID)
		}
	}
	for sender, ids := range statusReceipts(names) {
		if err = wa.Client.MarkRead(ctx, ids, time.Now(), types.StatusBroadcastJID, sender); err != nil {
			m.log.Warn().Err(err).Msg("Could not tell WhatsApp that status updates were seen")
		}
	}
}

// statusReceipts gives the updates of each person, by the names that WhatsApp has for them.
func statusReceipts(names []networkid.MessageID) map[types.JID][]types.MessageID {
	out := map[types.JID][]types.MessageID{}
	for _, name := range names {
		if p, err := waid.ParseMessageID(name); err == nil && p.Chat == types.StatusBroadcastJID {
			out[p.Sender] = append(out[p.Sender], p.ID)
		}
	}
	return out
}

func (m *Manager) queueStoryLooks(account string, posts []store.StatusPost) {
	l := &m.stories.storyLooks
	l.looksMu.Lock()
	defer l.looksMu.Unlock()
	if l.looks == nil {
		l.looks = map[string][]store.StatusPost{}
	}
	waiting, running := l.looks[account]
	l.looks[account] = append(waiting, posts...)
	if !running {
		go m.sendStoryLooks(account)
	}
}

// sendStoryLooks tells Instagram about the stories of one account until none is left. After a problem
// it drops the rest: asking on would only make it worse.
func (m *Manager) sendStoryLooks(account string) {
	l := &m.stories.storyLooks
	for {
		l.looksMu.Lock()
		waiting := l.looks[account]
		if len(waiting) == 0 || m.ctx.Err() != nil {
			delete(l.looks, account)
			l.looksMu.Unlock()
			return
		}
		l.looks[account] = waiting[1:]
		l.looksMu.Unlock()
		err := m.tellStorySeen(account, waiting[0])
		if errors.Is(err, errStoryGone) || errors.Is(err, store.ErrNotFound) {
			continue // that story is over; nothing was asked
		}
		if err != nil {
			m.log.Warn().Err(err).Msg("Could not tell Instagram that a story was seen")
			l.looksMu.Lock()
			l.looks[account] = nil
			l.looksMu.Unlock()
		}
		sleep(m.ctx, storySeenPause+rand.N(storySeenPause/2+1))
	}
}

func (m *Manager) tellStorySeen(account string, p store.StatusPost) error {
	ctx, cancel := context.WithTimeout(m.ctx, storySeenWait)
	defer cancel()
	msg, err := m.store.GetMessage(ctx, p.MessageID)
	if err != nil {
		return err
	}
	ref := storyOf(msg)
	_, person, ok := strings.Cut(ref, ".")
	if !ok {
		return errStoryGone
	}
	// Instagram's own number of the story is with the addresses of its files.
	s, err := m.storyAddress(ctx, msg, ref, time.Time{})
	if err != nil {
		return err
	}
	src, err := m.storySource(ctx, account)
	if err != nil {
		return err
	}
	return src.see(ctx, person, s.story)
}

// storyOf is the storyRef of a message, also when its files are here already.
func storyOf(msg *model.Message) string {
	for _, a := range msg.Attachments {
		for _, ref := range []string{a.RetryRef, strings.TrimPrefix(a.CoverURL, "/v1/media/")} {
			if isStory(ref) {
				return ref
			}
		}
	}
	return ""
}

func (s instagramSource) see(ctx context.Context, person string, st story) error {
	_, body, err := s.ic.Client.GetHTTP().MakeGraphQLRequest(ctx, storySeenMutation, storySeenVariables(person, st, time.Now()))
	if err != nil {
		return fmt.Errorf("tell that a story was seen: %w", err)
	}
	return storySeenAnswer(body)
}

func storySeenVariables(person string, s story, now time.Time) map[string]any {
	return map[string]any{
		"reelId": person, "reelMediaId": s.id, "reelMediaOwnerId": person,
		"reelMediaTakenAt": s.at.Unix(), "viewSeenAt": now.Unix(),
	}
}

func storySeenAnswer(body []byte) error {
	var res graphql.Response[struct {
		Seen *struct{} `json:"xdt_mark_story_reel_seen"`
	}]
	if err := json.Unmarshal(body, &res); err != nil {
		return errors.New("Instagram gave an answer about a seen story that Atrium does not understand") //nolint:staticcheck // a name
	}
	if res.ErrorCode != 0 {
		return fmt.Errorf("Instagram did not take that a story was seen (%d)", res.ErrorCode) //nolint:staticcheck // a name
	}
	if len(res.Errors) > 0 && res.Errors[0] != nil {
		return fmt.Errorf("Instagram did not take that a story was seen (%d)", res.Errors[0].Code) //nolint:staticcheck // a name
	}
	if res.Data.Seen == nil {
		return errors.New("Instagram did not say that it knows a story was seen") //nolint:staticcheck // a name
	}
	return nil
}
