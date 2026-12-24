# Adding a network

Atrium gets its networks from [mautrix](https://github.com/mautrix) connectors written for the `bridgev2` framework. The core runs each connector inside its own process, with its own small database and an in-process adapter (`localMX`) instead of a Matrix server. If a connector exists as a Go library, adding the network is mostly wiring: about five edits. This guide goes through them in order, using the real names from `core/internal/bridges`, `core/internal/networks` and the app.

Open a "Network request" issue first. Check three things before you write code: the licence of the connector (see [NOTICE](../NOTICE), AGPL-3.0 and MPL-2.0 fit), whether it is maintained, and what the network's terms say about unofficial clients.

## 1. Find a connector that works as a library

You need a Go package that returns a `bridgev2.NetworkConnector`. Look at how the existing ones are imported in `core/internal/bridges/connectors.go`, for example `go.mau.fi/mautrix-slack/pkg/connector`. It must not need a public HTTP endpoint or a Matrix homeserver, and it must build with `CGO_ENABLED=0`: the core is pure Go so it can be cross compiled for every system without a C toolchain. A connector that needs cgo or Rust goes behind a build tag: see `core/internal/bridges/signal.go` and [signal.md](signal.md).

```sh
cd core
go get <module>@<version>
go mod tidy
```

Keep the version pinned. Some connectors need a patched dependency, which shows up as a `replace` line in `core/go.mod` (read the existing ones for the pattern). Check that `go build ./cmd/atriumd` still works with `CGO_ENABLED=0`.

## 2. Add the network to the catalogue

`core/internal/networks/networks.go` holds `Catalogue`, the list of networks Atrium knows about, in the order the app shows them. An entry is an `Info`:

```go
{ID: "example", Name: "Example", Letter: "E", Color: "#336699", Caps: withMax(full, 4000)},
```

- `ID`: lowercase, stable, never renamed (it ends up in stored data and in `GET /v1/networks`).
- `Letter` and `Color`: used for the badge when the app has no logo.
- `Caps`: the default `model.ChatCapabilities` for the network. Start from `full` and use the helpers `with(...)` and `withMax(...)` to switch things off, as the Slack and Instagram entries do. These are only defaults for chats the connector cannot describe yet. Once connected, `chatCaps` in `bridges/caps.go` asks the connector what each chat can really do and the app only shows what is possible.

A network in the catalogue without a connector is reported as `planned`.

## 3. Register the connector

In `core/internal/bridges/connectors.go`, add a `Register` call in `init`. It takes a `Connector`:

```go
type Connector struct {
	Network string                                      // the catalogue ID
	New     func() (bridgev2.NetworkConnector, error)   // configured, not yet initialised
	Flows   []string                                    // login flows to offer, best first; empty means all
	Setup   Setup                                       // only when something is needed before the first login

	HistoryPause time.Duration                          // see below; leave out when it cannot go back in a chat
}
```

`HistoryPause` turns on the import of all older messages, and says how long that waits between two pages. Choose it long for a network that locks accounts which look automated: the import goes on for days, and nobody is in a hurry.

Use the `configured` helper to start the connector from its own example config and apply overrides on top:

```go
Register(Connector{
	Network: "example",
	Flows:   []string{example.LoginFlowIDQR, example.LoginFlowIDPassword},
	New: configured(func() bridgev2.NetworkConnector { return &example.ExampleConnector{} }, `
displayname_template: "{{ .DisplayName }}"
archive_tag: m.lowpriority
`),
})
```

Rules for the overrides: drop name suffixes that name the bridge (Atrium already shows the network), set `archive_tag: m.lowpriority` when the connector can mirror archiving (that is what localMX reads as "archived"), and turn on the features the app has a view for (polls, for example). Never ask users to edit YAML.

If the network needs a value once, such as personal API keys, implement `Setup` (see `bridges/telegram.go`):

```go
type Setup interface {
	Load(nc bridgev2.NetworkConnector, dir string) bool       // apply saved values, report whether ready
	Step() *model.LoginStep                                    // the form that asks for them
	Save(nc bridgev2.NetworkConnector, dir string, fields map[string]string) error
}
```

The form is an ordinary `user_input` step that appears before the first real login step. Values go to a file with mode `0600` in the connector's directory, never into the source. Secrets in `-ldflags` are fine for a build of your own, never in the repository.

`Manager.Start` starts every registered connector. One that fails to start is logged and skipped, the others keep running. Each network gets `bridges/<network>.db` in the data directory.

## 4. Write the words for the login

The login steps come from the connector and are translated to the `LoginStep` type in [api.md](api.md): `user_input`, `cookies`, `display_and_wait`, `webauthn` and `complete`. The app has a screen for each. What you must check is the wording, because connectors write for people who run a bridge:

- `flowTexts` in `bridges/logintext.go` maps `"<network>/<flow id>"` to a name and a one line description for the login method. Add one entry per flow in your `Flows` list, in plain words ("Scan a QR code", "Sign in on the website").
- `describeStep` in the same file replaces instructions that only make sense outside the app, such as "scan this QR code with your phone" for a specific app. Add a `case` for your network when its text mentions a bridge.
- For cookie logins the step lists the sign-in `url` and which cookies or headers to collect. The app opens an isolated window (`app/src/main/loginWindow.ts`, a fresh in-memory session that is dropped afterwards) and posts the values back. You normally need no code for this.

Mention known risks (rate limits, account restrictions) in the description of the flow.

## 5. Show the network in the app

- `app/src/renderer/src/lib/networks.ts`: add the network to `FALLBACKS` (name, letter, colour) so it also looks right before the core has answered.
- `app/src/renderer/src/lib/logos.ts`: add the mark in `LOGOS` if you have a licence for it (Simple Icons paths are CC0). Without one the badge shows the letter on the colour. Logos are trademarks of their owners and are only there to show which network a chat belongs to.
- Add the network to the table in [README.md](../README.md), to [ROADMAP.md](../ROADMAP.md) and the licence of the connector to [NOTICE](../NOTICE).

Nothing else in the app is network specific. Buttons appear or disappear from the `capabilities` of each chat.

## 6. Test

- **Unit and lifecycle.** `core/internal/bridges/bridge_test.go` has a `fakeNetwork` and `fakeClient` that implement the connector interfaces and a helper `startFake` that registers it, logs in and returns a `Manager`. Add a test next to `TestReceiveAndSend` for whatever is special about your network, then run `CGO_ENABLED=0 go vet ./... && CGO_ENABLED=0 go test ./...` from `core/`.
- **Demo.** `core/internal/demo` simulates networks for `atriumd --demo`. Add a sample account and chats if you want the network to show up there.
- **By hand, with your own account.** Log in, wait for the first import, send and receive text and a file, edit, delete and react where the network allows it, drop the network connection and check that the account reconnects, then log out: the local data of that account must be gone.
- **Logs.** Run with `--log-level debug` and check that no message text, token, cookie or phone number is written.

## 7. Ship

Add a line to `CHANGELOG.md` under Unreleased and open a pull request with the template. A maintainer reviews the licence, the risks and the tests.
