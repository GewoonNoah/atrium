package bridges

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/imroc/req/v3"
	"github.com/rs/zerolog"
	bluesky "go.mau.fi/mautrix-bluesky/pkg/connector"
	linkedin "go.mau.fi/mautrix-linkedin/pkg/connector"
	"maunium.net/go/mautrix/bridgev2"
	"maunium.net/go/mautrix/bridgev2/database"

	"github.com/IAMichan/atrium/core/internal/egress"
	"github.com/IAMichan/atrium/core/internal/events"
	"github.com/IAMichan/atrium/core/internal/media"
	"github.com/IAMichan/atrium/core/internal/model"
	"github.com/IAMichan/atrium/core/internal/store"
)

// No connector of Atrium in the cloud may reach the network of the server. The guard is for the whole
// program, so this runs in one of its own.
func TestNoConnectorReachesInside(t *testing.T) {
	const child = "ATRIUM_TEST_GUARD"
	if os.Getenv(child) == "" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestNoConnectorReachesInside$", "-test.v")
		cmd.Env = append(os.Environ(), child+"=1")
		if out, err := cmd.CombinedOutput(); err != nil || !strings.Contains(string(out), "--- PASS: TestNoConnectorReachesInside") {
			t.Fatalf("%v\n%s", err, out)
		}
		return
	}

	var hits atomic.Int32
	inside := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits.Add(1) }))
	defer inside.Close()
	egress.Guard()

	dir := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st, err := store.Open(ctx, filepath.Join(dir, "atrium.db"), events.NewHub())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	md, err := media.New(filepath.Join(dir, "media"))
	if err != nil {
		t.Fatal(err)
	}
	registry = slices.DeleteFunc(slices.Clone(registry), func(c Connector) bool {
		return !slices.Contains([]string{"bluesky", "linkedin", "slack"}, c.Network)
	})
	m := NewManager(zerolog.Nop(), st, md, dir)
	if err = m.Start(ctx); err != nil {
		t.Fatal(err)
	}
	defer m.Stop()
	network := func(name string) *bridgev2.Bridge {
		t.Helper()
		nb, err := m.net(name)
		if err != nil {
			t.Fatal(name, err)
		}
		return nb.br
	}
	refused := func(what string, c *http.Client) {
		t.Helper()
		resp, err := c.Get(inside.URL)
		if err == nil {
			_ = resp.Body.Close()
		}
		if !errors.Is(err, egress.ErrInside) {
			t.Errorf("%s: %v", what, err)
		}
	}

	// What most of them use.
	settings := network("slack").GetHTTPClientSettings()
	refused("the default", http.DefaultClient)
	refused("the settings", settings.Compile())
	refused("the settings with the handshake of Chrome", req.WithTransportOverride(settings, req.C().ImpersonateChrome()).Compile())

	refused("slack", &network("slack").Network.(*guardedSlack).MsgConv.HTTP)

	li := &bridgev2.UserLogin{UserLogin: &database.UserLogin{ID: "me", Metadata: &linkedin.UserLoginMetadata{}}, Bridge: network("linkedin")}
	if err = network("linkedin").Network.LoadUserLogin(ctx, li); err != nil {
		t.Fatal(err)
	}
	lc, err := linkedInHTTP(li.Client)
	if err != nil {
		t.Fatal(err)
	}
	refused("linkedin", lc)

	bs := &bridgev2.UserLogin{UserLogin: &database.UserLogin{ID: "me", Metadata: &bluesky.UserLoginMetadata{Host: inside.URL}}, Bridge: network("bluesky")}
	if err = network("bluesky").Network.LoadUserLogin(ctx, bs); err != nil {
		t.Fatal(err)
	}
	refused("bluesky", bs.Client.(*bluesky.BlueskyClient).XRPC.Client)
	refused("bluesky chats", bs.Client.(*bluesky.BlueskyClient).ChatRPC.Client)

	// A person who signs in types the address of the server.
	step, err := m.StartLogin(ctx, "bluesky", network("bluesky").Network.GetLoginFlows()[0].ID, "")
	if err != nil {
		t.Fatal(err)
	}
	before := time.Now()
	_, err = m.SubmitLogin(ctx, step.LoginID, model.LoginSubmit{StepID: step.StepID, Fields: map[string]string{
		"domain": strings.TrimPrefix(inside.URL, "https://"), "username": "alex", "password": "made-up",
	}})
	if err == nil || !strings.Contains(err.Error(), "only reach servers on the internet") {
		t.Errorf("signed in: %v", err)
	}
	if took := time.Since(before); took > 2*time.Second {
		t.Errorf("it tried again for %s", took)
	}
	if n := hits.Load(); n != 0 {
		t.Errorf("%d connections got inside", n)
	}
}

// The connectors that make connections of their own go past http.DefaultTransport and the settings of
// Atrium. When an update adds a place, look whether an address from outside gets there, and guard it.
func TestTheConnectorsDialWhereWeKnow(t *testing.T) {
	known := map[string]string{
		"mautrix-bluesky/pkg/connector/client.go":           "guardedBluesky",
		"mautrix-bluesky/pkg/connector/login.go":            "guardedBluesky",
		"mautrix-linkedin/pkg/linkedingo/client.go":         "guardedLinkedIn",
		"mautrix-slack/pkg/msgconv/msgconv.go":              "guardedSlack",
		"mautrix-discord/pkg/meowcord/voice.go":             "the voice server that Discord names, which gets packets and no request",
		"mautrix-signal/pkg/signalmeow/web/web.go":          "only the servers of Signal",
		"mautrix-telegram/pkg/connector/proxy.go":           "only with a proxy, and Atrium sets none",
		"mautrix-telegram/pkg/gotd/telegram/dcs/plain.go":   "only the servers of Telegram",
		"mautrix-telegram/pkg/gotd/telegram/dcs/mtproxy.go": "only with a proxy, and Atrium sets none",
		"mautrix-whatsapp/pkg/connector/connector.go":       "one page of WhatsApp, for its version",
	}
	out, err := exec.Command("go", "list", "-deps", "-f", "{{.ImportPath}}\t{{.Dir}}", ".").Output()
	if err != nil {
		t.Skip("the go tool is not here: ", err)
	}
	own := regexp.MustCompile(`http\.Transport\{|net\.Dial|net\.Dialer\{|net\.Dialer$|util\.RobustHTTPClient\(`)
	found, looked := map[string]bool{}, map[string]bool{} // Signal is not in every build
	for line := range strings.Lines(string(out)) {
		pkg, dir, _ := strings.Cut(strings.TrimSpace(line), "\t")
		pkg, ok := strings.CutPrefix(pkg, "go.mau.fi/")
		if !ok || !strings.HasPrefix(pkg, "mautrix-") {
			continue
		}
		looked[pkg] = true
		files, _ := filepath.Glob(filepath.Join(dir, "*.go"))
		for _, f := range files {
			if strings.HasSuffix(f, "_test.go") {
				continue
			}
			src, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			for l := range strings.Lines(string(src)) {
				if own.MatchString(strings.TrimSpace(l)) {
					found[pkg+"/"+filepath.Base(f)] = true
				}
			}
		}
	}
	for _, f := range slices.Sorted(maps.Keys(found)) {
		if known[f] == "" {
			t.Errorf("%s makes connections of its own", f)
		}
	}
	for _, f := range slices.Sorted(maps.Keys(known)) {
		if looked[path.Dir(f)] && !found[f] {
			t.Errorf("%s does not any more, so it can go from the list", f)
		}
	}
}
