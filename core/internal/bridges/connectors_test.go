package bridges

import (
	"testing"
	"time"

	gmessages "go.mau.fi/mautrix-gmessages/pkg/connector"
	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	instagram "go.mau.fi/mautrix-meta/pkg/igconnector"
	twitter "go.mau.fi/mautrix-twitter/pkg/connector"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"
)

func newConnector(t *testing.T, network string) bridgev2.NetworkConnector {
	t.Helper()
	for _, c := range registry {
		if c.Network == network {
			nc, err := c.New()
			if err != nil {
				t.Fatal(err)
			}
			return nc
		}
	}
	t.Fatalf("no connector for %s", network)
	return nil
}

// The overrides sit on top of the example config of the connector: what they do not name stays.
func TestWhatsAppHistoryConfig(t *testing.T) {
	hs := newConnector(t, "whatsapp").(*whatsapp.WhatsAppConnector).Config.HistorySync
	if hs.DispatchWait != 5*time.Second || hs.MaxInitialConversations != -1 || !hs.RequestFullSync {
		t.Fatalf("history sync: wait %v, conversations %d, full %v", hs.DispatchWait, hs.MaxInitialConversations, hs.RequestFullSync)
	}
	// The connector leaves the whole block out when one of these is 0.
	if c := hs.FullSyncConfig; c.DaysLimit < 3*365 || c.SizeLimit == 0 || c.StorageQuota == 0 {
		t.Fatalf("full sync: %+v", c)
	}
}

// By themselves the connectors stop after the newest 10 to 25 chats.
func TestOlderChatsComeIn(t *testing.T) {
	if c := newConnector(t, "instagram").(*instagram.IGConnector).Config.ThreadBackfill; !c.Enabled() || c.BatchCount != 100 || c.BatchDelay != 3*time.Second {
		t.Errorf("instagram: %+v", c)
	}
	if n := newConnector(t, "linkedin").(*linkedin.LinkedInConnector).Config.Sync.CreateLimit; n != 500 {
		t.Errorf("linkedin: %d", n)
	}
	if n := newConnector(t, "twitter").(*twitter.TwitterConnector).Config.ConversationSyncLimit; n != 200 {
		t.Errorf("twitter: %d", n)
	}
	if n := newConnector(t, "gmessages").(*gmessages.GMConnector).Config.InitialChatSyncCount; n != 200 {
		t.Errorf("gmessages: %d", n)
	}
}
