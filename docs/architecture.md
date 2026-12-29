# Architecture

Atrium is a desktop app with a separate local daemon. This page explains the parts, how data flows, what is stored and how the app is kept safe. Everything stays on your computer. The optional [sync account](sync.md), and [Atrium in the browser](web.md) that goes through it, are the exceptions, and both are off by default. For numbers on speed see [performance.md](performance.md).

## Overview

```
+---------------------------- Atrium app (Electron) -----------------------------+
|  Renderer: React + TypeScript            Main process (Node)                    |
|  inbox, chats, login, command bar        starts and watches the core,           |
|  zustand store, plain CSS                login windows, tray, notifications,    |
|                                          update check, AI and GIF requests      |
+--------------------------------------+------------------------------------------+
                                       | HTTP + WebSocket on 127.0.0.1,
                                       | random port, bearer token (docs/api.md)
+--------------------------------------v------------------------------------------+
|                      atriumd (Go, CGO_ENABLED=0), core/                            |
|  internal/api       routes, stream, access checks                                  |
|  internal/store     SQLite: accounts, contacts, chats, messages, search            |
|  internal/bridges   one bridgev2 connector per network + localMX adapter           |
|  internal/events    numbered events with a replay buffer                           |
|  internal/mail      mailboxes: IMAP, SMTP, and jobs for web mailboxes             |
|  internal/calendar  calendars: Infaris, CalDAV, Microsoft and iCal                |
|  internal/media     files stored by content hash                                   |
|  internal/schedule  scheduled messages, reminders, snooze wake-ups                 |
|  internal/handsfree understands and answers by voice, page for a phone, T3 Code    |
|  internal/webaccess lets your own signed-in browser in (docs/web.md)               |
|  internal/demo      sample data and a simulated network (--demo)                   |
+--------------------------------------+------------------------------------------+
                                       | direct connections, no Atrium server
                                       v
                          WhatsApp, Telegram, Slack, Instagram, ...
```

## Processes

- The app is the parent. The main process (`app/src/main/core.ts`) starts `atriumd --with-parent --data-dir <userData>/core` and reads one JSON line from its stdout: `{"event":"ready","port":...,"token":...,"version":...}`. If the core stops, the app restarts it with a growing delay and the renderer shows a calm "reconnecting" state. When the app quits, closing its stdin makes the core exit.
- The core is a **separate process**, not a library in Electron. A crash in the core does not take the window down. Any other program can be a client of the same API (see [api.md](api.md)); the app has no private channel.
- The core listens on loopback only, on a random port, and wants a random token on every request. The renderer never holds the connection details longer than needed and has no Node access (`contextIsolation`, sandbox, a Content Security Policy that only allows the local core).
- The renderer talks to the core directly, with `fetch` and one WebSocket (`app/src/renderer/src/api`). The main process is used only for things a web page cannot do: windows, the system tray, notifications, the system keychain, login windows, and requests to the outside that should not run in the renderer (GIF search, AI, update check).

## The core

### Store

`internal/store` is one SQLite database (`atrium.db`) with the pure Go driver `modernc.org/sqlite`, so the core needs no C compiler and cross compiles for every system. It runs in WAL mode. All writes go through one connection and reads use a small pool of read-only connections, so reading the inbox never waits behind a long import. Messages are searched with FTS5 (`messages_fts`). The app's own domain is small:

| Entity | What it is |
| --- | --- |
| Account | One login on one network, with a state (`connected`, `backfilling`, `bad_credentials`, ...). |
| Chat | A conversation on one account: direct, group or channel. Holds unread counts, pin, mute, archive, snooze, labels and what the network allows (`capabilities`). |
| Message | Text and media, replies, reactions, edits, polls, locations, delivery status. |
| Identity and Contact | An identity is one person on one network. A contact merges several identities, which is how one friend on three networks becomes one conversation. |
| Label, Reminder, Scheduled | Things only Atrium knows about. They never go to a network. |

Each connector keeps its own protocol state (keys, sessions) in its own database under `bridges/`. The two sets of tables never share a schema.

### Connectors and localMX

The network protocols come from mautrix `bridgev2` connectors, Go libraries made to run as Matrix bridges. A bridge expects a Matrix server to create rooms and send events as virtual users. Atrium has no Matrix server. `internal/bridges/localmx.go` implements the `MatrixConnector` interface inside the process and turns what a bridge would send to a server straight into rows of the store:

| The connector does | localMX does |
| --- | --- |
| Create a room | Create or update a chat |
| Send a message as a virtual user | Write the message, publish an event |
| Send history in batches | Insert in bulk, never raising unread counts |
| Report a message status | Update the message status |
| Report its state | Update the account state |

The other way round, "send" in the API becomes an event queued on the right bridge, and the status that comes back updates the message. Matrix identifiers exist only inside this package. The fake server name `atrium.local` never leaves the process.

Snapchat has no library: it only lets its own apps in. `internal/snapchat` is a `bridgev2` connector that talks to the official web client, which the desktop app runs in a view without a window (`app/src/main/snapchat`). `internal/webhost` carries the requests and events between the two over the local API. The script in that page finds the parts it needs by what they contain, because their names change with every release; `inject.js` is the place to look when Snapchat stops working.

Web mailboxes run in the page of their provider as well (`app/src/main/mailWeb*.ts`). A script in an isolated world looks at the page and presses in it (`mailWebScript.ts`). Outlook gets its lists in a worker, which hands them to the page in messages; `mailWebTap.ts` looks along at those, in the world of the page, and asks for nothing itself. `util/mailWebData.ts` checks what comes in. The rows in view always decide: a list from there counts only when they are in it, one after another, and without it Atrium scrolls through the page. A conversation comes the same way when a mail is opened: the core asks for it with a job (`core/internal/mail/webread.go`), cleans the HTML like that of other mail and keeps it in memory only. Without it Atrium takes what the reading pane shows.

`Manager` (`bridges/manager.go`) starts one bridge per registered connector. One that fails is logged and skipped. How to add a network is in [adding-a-network.md](adding-a-network.md).

### Events

Every change to the store is published on `internal/events`: a numbered event goes to all stream subscribers and into a ring buffer of the last 4096. A client that reconnects with `?since=<seq>` gets what it missed, or `resync: true` when the buffer no longer reaches back or the core restarted. The list of events is in [api.md](api.md#events).

### Media

Files are stored by SHA-256 of their content (`internal/media`), so the same picture arriving twice is kept once and an ID can never point at different bytes. They are served by `GET /v1/media/{id}`; only images, audio and video are shown inline and everything is served with a strict Content Security Policy. Voice recordings from the app (WebM) are rewrapped as Ogg Opus without re-encoding (`internal/voice`).

### Calls

`internal/calls` keeps the calls that are going on, whatever the network. A network brings a `Line`, and one client has the sound: the app on this computer, another one that follows this Atrium, or a browser. WhatsApp calls are made by a copy of meowcaller (`third_party/meowcaller`), and sound and picture go through the core. The sound is standard Opus: Atrium does not have MLow, the codec of Meta, and never announces it (see `ATRIUM.md` there). For Telegram the core only does the signalling (`internal/tgcall`), and the app makes the WebRTC connection itself. When a call is over it becomes a message of kind `call`, which is all that the Calls page reads.

### Scheduling

`internal/schedule` is one loop that sends scheduled messages, fires reminders (and drops "if no reply" ones when an answer came) and wakes snoozed chats at their time. They live in the database, so they survive a restart.

### Hands-free

`internal/handsfree` is the conversation: text goes in, a sentence to say comes out. Every device uses the same one, so the clients only listen and talk: the app window (`app/src/renderer/src/lib/handsfree.ts`), the page for a phone (`page/`) and a Siri shortcut. Rules in `parse.go` understand Dutch and English without a network; an AI only gets what they do not know, and only if the person wants that. The window lends its commands to a conversation (`features/voiceCommands.ts`): the core picks one by its words and the window runs it. When a sentence is over, and whether someone talks through the voice, the window decides on the words (`lib/voiceTurn.ts`). What it does goes through the routes of the local API, in the process, so the same checks apply. Work for T3 Code is started with its command line and looked at until it is done. The phone has a listener of its own with its own key (`phone.go`), apart from the local API. When the app shows the chats of another Atrium, `api/handsfreethere.go` gives the conversation the chats of both and takes every action to the side that has the chat. An always-on Atrium runs a conversation of its own for browsers (`Options.Cloud`), without mail, agents and phone, with its settings in the sealed database. See [hands-free.md](hands-free.md).

## The app

`app/src/renderer/src` has the UI. The pieces that matter for how it behaves:

- `api/`: the typed HTTP client, and a WebSocket that reconnects with backoff and resumes from the last sequence number.
- `store/`: one zustand store. Events from the stream go through the pure function `applyEvent` in `store/reducers.ts`, so a duplicate or out of order event cannot corrupt the state. Actions are split by theme (`sending`, `conversations`, `people`, `login`, `ui`).
- `lib/`: small, tested helpers: merging chats of one contact into one conversation (`merge.ts`), filters of the inbox, label hours, natural language times (`when.ts`), keyboard shortcuts, the choices behind the quick actions on messages and chats (`quick.ts`), the timeline builder.
- `features/` and `components/`: screens and the shared parts of the interface.
- Sending is optimistic: the message shows at once as pending, with a `client_txn_id`, and is swapped for the real one when the core answers. A failure leaves it in place with a retry. With "undo send" on, the message is held back for a few seconds first (`store/sending.ts`).
- What a chat cannot do is hidden, from the `capabilities` the core reports.

## Event flow

Incoming:

```
network -> connector -> localMX -> store (SQLite) -> event on the stream -> app
                           |                \-> search index
                           \-> media written to disk
```

1. The connector receives a message and hands it to localMX.
2. localMX finds or creates the chat and the person, and skips a message it already has.
3. The store writes it and emits `message.upserted` and `chat.updated`.
4. The app updates. If it missed events it reconnects with `?since=` and catches up or reloads.

Outgoing:

```
app -> POST /v1/chats/{id}/messages (client_txn_id) -> bridge -> network
app <- message (pending) ...... event: message.upserted (sent, delivered, read or failed)
```

## Where things are stored

See [privacy.md](privacy.md) for the full list. In short: the core keeps its data in `<app data>/core` (database, media, connector databases), the app keeps preferences and drafts in the web storage of its window, window position and desktop settings in small JSON files, and API keys you add (AI, GIF) encrypted by the system keychain.

## Security model

- **Local API.** Loopback only, token on every request, `Host` and `Origin` checked. Details in [api.md](api.md#access-rules).
- **Secrets.** API keys that you type in the app are stored encrypted with the operating system's keychain (Electron `safeStorage`) and are never sent back to the renderer. If the system has no keychain, the app refuses to store them rather than store them in the clear. Network sessions are stored by the connectors in the data directory, on Windows and Linux sealed with a key from the keychain (`internal/bridges/sealed.go`). The rest of the data directory is not encrypted by Atrium, except what is kept of deleted messages (`internal/vault`, `internal/kept`) and of an Atrium in the cloud, where all of it is (`internal/atrest`, [cloud.md](cloud.md#how-it-is-protected)): use full disk encryption.
- **Atrium in the browser.** Off by default. The computer connects out to the sync server and opens nothing. A browser gets a fixed list of routes over an end-to-end encrypted connection. The page itself comes from the sync server, so its owner has to be trusted. See [web.md](web.md#what-you-trust).
- **An always-on Atrium.** The same core on a server of the person, without any port (`atriumd serve`). The local core of an app can follow it: it passes on what is about chats and networks, over the same encrypted connection. The app can show the networks of its own computer beside it: `api/both.ts` asks both and makes one list, for the app and for the browser. See [always-on.md](always-on.md).
- **Isolated logins.** Sign-in pages open in a separate window with a throw away session that is dropped afterwards. Only the values the connector asked for go to the core.
- **No telemetry.** No analytics and no crash upload.
- **Untrusted content.** Messages come from strangers. Rich text is reduced to a small safe set before it is shown, links open in your normal browser, and media is served with a locked down policy.
- **Releases.** Built in CI from a commit on `main`, with a signed list of checksums. The app installs an update only when that signature and the checksum are right. See [releases.md](releases.md).

Report a problem privately, as described in [SECURITY.md](../SECURITY.md).
