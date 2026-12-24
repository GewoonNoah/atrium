package bridges

import (
	"bytes"
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/rs/zerolog"
	messenger "go.mau.fi/mautrix-meta/pkg/connector"
	"go.mau.fi/mautrix-meta/pkg/metaid"
	whatsapp "go.mau.fi/mautrix-whatsapp/pkg/connector"
	"go.mau.fi/whatsmeow"
	wastore "go.mau.fi/whatsmeow/store"
	waLog "go.mau.fi/whatsmeow/util/log"
	"maunium.net/go/mautrix/bridgev2"

	"github.com/IAMichan/atrium/core/internal/model"
)

func TestStayOnline(t *testing.T) {
	m, shy, chats := startShy(t, Connector{TypingNeedsViewer: true, StandIn: func() *bridgev2.Portal {
		p := standIn(nil)
		p.ID = "stand-in"
		return p
	}})
	old := viewingTimeout
	t.Cleanup(func() { viewingTimeout = old })

	ctx := context.Background()
	here := func(on bool) {
		t.Helper()
		if err := m.Here(ctx, on); err != nil {
			t.Fatal(err)
		}
	}
	heard := func(want ...string) {
		t.Helper()
		eventually(t, "the network to hear it", func() (bool, bool) { return true, len(shy.opened()) >= len(want) })
		time.Sleep(3 * viewingGrace)
		if got := shy.opened(); !slices.Equal(got, want) {
			t.Fatalf("the network got %q, want %q", got, want)
		}
	}

	// Nobody asked to stay online.
	here(true)
	here(false)
	heard()
	if err := m.store.SetTypedSettings(ctx, model.TypedSettings{On: true, StayOnline: true}); err != nil {
		t.Fatal(err)
	}
	here(true)
	heard("stand-in")
	// Closing a chat does not end it, walking away does.
	view(t, m, chats["bob"], true)
	heard("stand-in", "bob")
	view(t, m, chats["bob"], false)
	heard("stand-in", "bob", "stand-in")
	here(false)
	here(false)
	heard("stand-in", "bob", "stand-in", "")

	// It also ends when the app does not say anything any more.
	viewingTimeout = 100 * time.Millisecond
	here(true)
	heard("stand-in", "bob", "stand-in", "", "stand-in", "")
}

func TestOnlyTheseNetworksStayOnline(t *testing.T) {
	var got []string
	for _, c := range registry {
		if c.StandIn != nil {
			got = append(got, c.Network)
		}
	}
	slices.Sort(got)
	if want := []string{"messenger", "whatsapp"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// The connectors change now and then. This is what online.go counts on: a stand-in makes them go
// online, and nothing else.
func TestStandInGoesOnline(t *testing.T) {
	line := whatsmeow.NewClient(&wastore.Device{PushName: "Me"}, waLog.Noop)
	for name, c := range map[string]struct {
		client bridgev2.ChatViewingNetworkAPI
		portal *bridgev2.Portal
	}{
		"whatsapp": {&whatsapp.WhatsAppClient{Client: line}, whatsAppStandIn()},
		"messenger": {&messenger.MetaClient{
			E2EEClient: line, LoginMeta: &metaid.UserLoginMetadata{}, Main: &messenger.MetaConnector{Bridge: &bridgev2.Bridge{}},
		}, messengerStandIn()},
	} {
		var out bytes.Buffer
		ctx := zerolog.New(&out).WithContext(context.Background())
		if err := c.client.HandleMatrixViewingChat(ctx, &bridgev2.MatrixViewingChat{Portal: c.portal}); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		// There is no connection, so all it can do is say that it tried.
		if n := strings.Count(out.String(), "Failed to set presence"); n != 1 || strings.Count(out.String(), "\n") != 1 {
			t.Errorf("%s did something else: %s", name, out.String())
		}
	}
}
