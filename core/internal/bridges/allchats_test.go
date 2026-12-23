package bridges

import (
	"context"
	"testing"
	"time"

	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	"go.mau.fi/util/jsontime"
	"go.mau.fi/whatsmeow/types"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"

	"github.com/IAMichan/atrium/core/internal/store"
)

func TestJoinedGroupsAreAddedOnce(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	group := func(user, name string) *types.GroupInfo {
		return &types.GroupInfo{JID: types.NewJID(user, types.GroupServer), GroupName: types.GroupName{Name: name}}
	}
	community := group("3", "Community")
	community.IsParent = true
	groups := []*types.GroupInfo{group("1", "One"), nil, group("2", "Two"), community}
	asked := make(chan string, 10)
	info := func(_ context.Context, p *bridgev2.Portal) (*bridgev2.ChatInfo, error) {
		asked <- string(p.ID)
		out := client.chatInfo("team")
		out.Type = new(database.RoomType)
		return out, nil
	}
	for range 2 {
		if err := nb.mx.addGroups(ctx, client.login, groups, info, 0); err != nil {
			t.Fatal(err)
		}
		eventually(t, "two groups", func() (bool, bool) {
			chats, _, err := st.ListChats(ctx, store.ChatFilter{})
			return true, err == nil && len(chats) == 2
		})
	}
	if len(asked) != 2 {
		t.Errorf("asked about %d groups, want 2", len(asked))
	}
}

func TestGroupsWaitForTheHistory(t *testing.T) {
	now := time.Now()
	if d := groupsDelay(now, now); d != groupsFirst {
		t.Errorf("just linked: %v", d)
	}
	if d := groupsDelay(now.Add(-24*time.Hour), now); d != groupsWait {
		t.Errorf("linked yesterday: %v", d)
	}
}

func TestForgetLinkedInList(t *testing.T) {
	at := jsontime.UM(time.Now())
	meta := &linkedin.UserLoginMetadata{XLITrack: "keep", ConversationsSyncedUpTo: at, PartialSyncStart: at, PartialSyncOldest: at}
	forgetLinkedInList(meta)
	if !meta.ConversationsSyncedUpTo.IsZero() || !meta.PartialSyncStart.IsZero() || !meta.PartialSyncOldest.IsZero() || meta.XLITrack != "keep" {
		t.Errorf("metadata: %+v", meta)
	}
}
