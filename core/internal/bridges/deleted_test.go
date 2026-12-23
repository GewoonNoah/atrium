package bridges

import (
	"context"
	"fmt"
	"testing"

	"maunium.net/go/mautrix/event"
	"maunium.net/go/mautrix/id"

	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
	"github.com/IAMichan/atrium/core/internal/vault"
)

// What somebody deletes is kept; what disappears because its time is up only with the setting.
func TestDeletedAndDisappeared(t *testing.T) {
	m, st, client, _ := startFake(t)
	ctx := context.Background()
	chat := openChat(t, st, client, "bob")
	nb, err := m.net("signal")
	if err != nil {
		t.Fatal(err)
	}
	st.SetKeep(store.Keep{Vault: vault.InMemory()})
	for _, c := range []struct {
		reason  string
		setting bool
		kept    bool
	}{{"", false, true}, {timeIsUp, false, false}, {timeIsUp, true, true}} {
		reason, kept := c.reason, c.kept
		if err = st.SetKeepsVanishing(ctx, c.setting); err != nil {
			t.Fatal(err)
		}
		client.receive("bob", "bob", fmt.Sprintf("gone-%v", c), "Meet at nine")
		msg := eventually(t, "the message", func() (*model.Message, bool) {
			msgs, _, _ := st.ListMessages(ctx, []string{chat.ID}, 0, 50)
			for _, m := range msgs {
				if m.Text == "Meet at nine" {
					return m, true
				}
			}
			return nil, false
		})
		target := EventIDFromMessage(msg.ID)
		if _, err = nb.mx.bot.SendMessage(ctx, id.RoomID(chat.RoomID), event.EventRedaction, &event.Content{
			Parsed: &event.RedactionEventContent{Redacts: target, Reason: reason},
		}, nil); err != nil {
			t.Fatal(err)
		}
		if msg, err = st.GetMessage(ctx, msg.ID); err != nil || !msg.Deleted || msg.Kept != kept {
			t.Errorf("reason %q: %+v %v", reason, msg, err)
		}
	}
}
