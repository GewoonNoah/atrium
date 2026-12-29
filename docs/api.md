# Local API

The Atrium core (`atriumd`) serves a small HTTP and WebSocket API on your own computer. The desktop app is its main client, and your own scripts can be one too. This page lists every route, what it takes and what it returns. The code is in `core/internal/api`, the shapes are in `core/internal/model` and, for TypeScript, in `app/src/renderer/src/api/types.ts`.

Everything on this page was checked against a core started with `atriumd --demo`. Mail has a page of its own, [api-mail.md](api-mail.md). A test compares the routes on both pages with the code. A browser that is signed in to that account may use part of this API; the rest answers it with `403 only_on_computer`. See [web.md](web.md).

Contents: [Start and connect](#start-and-connect) · [Access rules](#access-rules) · [Conventions](#conventions) · [Routes](#routes) · [Events](#events) · [Examples](#examples)

## Start and connect

```sh
atriumd --demo            # sample data, connects to nothing, data is deleted on exit
atriumd --data-dir ./data # real data in ./data
```

Flags: `--data-dir`, `--addr` (default `127.0.0.1:0`, loopback only), `--log-level`, `--allow-origin` (extra browser origins for development), `--demo`, `--with-parent` (exit when stdin closes, used by the app) and `--version`.

On start the core prints one line on stdout. Read it to find the port and the token:

```json
{"event":"ready","port":63649,"token":"<random, new on every start>","version":"0.1.0-dev"}
```

The token changes on every start and exists only in memory. Treat it like a password: do not log it or paste it into a bug report.

## Access rules

Every request must pass three checks, in this order. A failure answers before any route runs.

1. **Host.** The `Host` header must be `127.0.0.1`, `localhost` or `::1`, whatever the port. Anything else gets `403 forbidden`. This stops DNS rebinding.
2. **Origin.** A request without an `Origin` header (curl, scripts, the Electron main process) passes. A request with one must use `atrium://app` (the packaged app) or an origin given with `--allow-origin`. Otherwise `403 forbidden_origin`. Allowed origins get CORS headers, and an `OPTIONS` preflight answers `204`.
3. **Token.** Send `Authorization: Bearer <token>`. Compared in constant time, wrong or missing gives `401 unauthorized`. Browsers cannot set headers on `<img>` and WebSocket requests, so two routes take a limited value in the URL instead of the token:
   - `GET /v1/stream` takes `?ticket=<ticket>`. A ticket comes from `POST /v1/stream/ticket` (sent with the bearer token) as `{ticket, expires_in}`. It works once and for 30 seconds, only on the stream, so a URL in a log holds nothing that is still valid. The API token in the stream URL is refused. A client that can set headers (curl, Node scripts) may open the stream with the bearer token directly.
   - `GET /v1/media/{id}` takes `?token=<media token>`, a separate value derived from the token: `hex(HMAC-SHA256(key = token, message = "atrium-media-v1"))`. It opens media and nothing else, so a media URL that ends up in a log or a copied link gives away no other part of the API. The API token itself is refused in a media URL, and the media token is refused everywhere else (also as a bearer token and on the stream), and a stream ticket works nowhere else.

The core refuses to listen on anything but a loopback address, and refuses a token shorter than 16 characters.

Responses carry `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. JSON answers are sent with `Cache-Control: no-store`.

## Conventions

- JSON in, JSON out, UTF-8. Request bodies are limited to 1 MiB (file uploads to the file limit, see "Media").
- Times are Unix milliseconds. IDs are opaque strings.
- `204 No Content` means success without a body.
- A `limit` over the maximum counts as the maximum, and without one the default is used.
- Fields that are empty are left out of the JSON (for example `avatar_url`, `muted_until`).
- `client_txn_id` is an ID you make up for a message you send. The core returns it on the message, so you can match your optimistic copy to the real one, and a retry with the same value is recognised.
- Media in answers is a relative URL such as `/v1/media/<id>`. Prefix it with the base URL.
- What a chat can do depends on its network. Read `capabilities` on the chat: when a capability is `false` the route answers `400` instead of trying.

### Errors

```json
{"error":{"code":"bad_request","message":"The message is empty"}}
```

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | The input is not valid, or the network cannot do this. The message says what to change. |
| 401 | `unauthorized` | Missing or wrong token. |
| 403 | `forbidden` | Unexpected `Host` header. |
| 403 | `forbidden_origin` | The `Origin` is not allowed. |
| 403 | `only_on_computer` | A browser asked for something that only works in the app. |
| 403 | `not_from_here` | A browser can only read what coding agents do on a normal computer. |
| 403 | `not_allowed` | The level for AI agents is too low for this. |
| 404 | `not_found` | The thing does not exist (also: unknown media ID). |
| 409 | `busy`, `conflict`, `finished`, ... | It clashes with something else, such as a message that is being sent right now, a call on another screen or a mailbox that is there already. |
| 410 | `gone`, `call_over` | It was there, and is over. |
| 413 | `too_large` | The file is larger than fits or is allowed. |
| 422 | `sync_...` | The sync server refused it. What comes after `sync_` is the code of that server. |
| 503 | `offline`, `cancelled` | Something that is needed does not answer (the Atrium whose chats are shown, a mailbox, the sync server), or the request was stopped. Trying again can work. |
| 504 | `no_window` | No window of the app answered. |
| 507 | `low_disk`, `no_room` | The disk is too full. |
| 422 | `failed` | The request was fine but the action failed, for example the network refused it. The message is a sentence for people. |

## Routes

`{id}` is a path parameter. Unless said otherwise a successful route returns the changed object.

### Status

| Route | Answer |
| --- | --- |
| `GET /v1/health` | `{version, uptime_ms, demo, always_on, accounts: {total, healthy}}`. `healthy` counts `connected` and `backfilling`. `always_on` is `true` when the answers come from an [always-on Atrium](always-on.md); the core then passes requests about chats and networks on to it, and answers `503 offline` when it cannot be reached. |
| `GET /v1/networks` | List of `Network`: `{id, name, letter, color, status: "available" \| "planned", login_flows: [{id, name, description}]}`. Available networks come first. |

### Accounts and logins

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/accounts` | | List of `Account`: `{id, network, display_name, handle, avatar_url?, custom_name?, state, state_message?, last_event_at?, created_at}`, oldest first. `custom_name` is a name the user gave the account; show it next to the network wherever two accounts of one network exist. `created_at` is when the account was added, in milliseconds. `state` is `connecting`, `connected`, `backfilling`, `transient_disconnect`, `bad_credentials`, `logged_out` or `unknown`. |
| `PATCH /v1/accounts/{id}` | `{custom_name}` | The account. At most 40 characters on one line, empty clears. |
| `POST /v1/accounts/{id}/reconnect` | | The account. |
| `DELETE /v1/accounts/{id}` | | `204`. Logs out and removes the local data of this account. |
| `GET /v1/accounts/{id}/status` | | What colleagues see of a Microsoft Teams account: `{availability, note, away?: {on, text, outside?, from?, until?}}`. `availability` is `available`, `busy`, `do_not_disturb`, `be_right_back`, `away` or `offline`, and empty when Teams says something else. `away` are the automatic replies, with `outside` for people of other organisations and `from` and `until` in milliseconds; it is left out when the organisation does not let Atrium see them. `422` on other networks. |
| `PUT /v1/accounts/{id}/status` | `{availability?, note?, away?}` | `204`. Changes only what is given. `availability: "auto"` lets Teams choose again, and an empty `note` removes it (at most 280 characters). |
| `GET /v1/accounts/{id}/sticker-packs` | | List of `StickerPack`: `{url, name, added?, own?, stickers?: [{id, media_id, url, mime, label?}], moving?}`, here without the stickers. Only WhatsApp, Signal and Telegram have packs. WhatsApp also has one with `own`: the favourites of the user there and the stickers they sent. |
| `POST /v1/accounts/{id}/sticker-packs` | `{url, add?: bool}` | The `StickerPack` behind a link, with its `stickers`. With `add` it stays in the list. `moving` counts the stickers that Atrium cannot send because they move. |
| `DELETE /v1/accounts/{id}/sticker-packs` | query `url` | `204`. Takes a pack out of the list. |
| `POST /v1/accounts/{id}/meetings` | `{subject}` | `{link}`: the link to a new Microsoft Teams meeting that can start right away. Nothing is sent. Needs `capabilities.meeting` in the chat. |
| `POST /v1/logins` | `{network, flow_id, account_id?}` | A `LoginStep`. With `account_id` it does something more for an account that is here already: `messenger-history-restore` gets the old messages of encrypted Messenger chats, and `challenge` shows Signal that the user is not a robot after a message failed for that. |
| `POST /v1/logins/{id}/submit` | `{step_id, fields?, cookies?, webauthn?}` | The next `LoginStep`. |
| `POST /v1/logins/{id}/wait` | `{step_id}` | The next `LoginStep`, when a `display_and_wait` step (QR code) finishes or changes. Long poll. |
| `DELETE /v1/logins/{id}` | | `204`. Cancels the login. |

`{id}` of a login is the `login_id` of the step. A `LoginStep` is `{login_id, type, step_id, instructions, ...}`:

| `type` | Extra fields | What to do |
| --- | --- | --- |
| `user_input` | `fields: [{id, type, name, description?, placeholder?, default_value?, optional?, pattern?, options?}]` | Ask the user, then `submit` with `fields: {<id>: <value>}`. |
| `cookies` | `cookies: {url, user_agent?, wait_for_url_pattern?, extract_js?, fields: [{id, required, sources}]}` | Open a sign-in page in an isolated window, collect the values, then `submit` with `cookies: {<id>: <value>}`. |
| `display_and_wait` | `display: {type: "qr" \| "emoji" \| "code" \| "nothing", data?, image_url?, can_cancel?}` | Show it and call `wait`. |
| `webauthn` | `webauthn: {url?, public_key}` | Answer with `webauthn` in `submit`. |
| `complete` | `complete: {account_id}` | Done. |

A step can also carry `error` (the network rejected the last answer, the same step can be retried) and `help_url`. Some networks need one-time setup before the first login (for example personal API keys for Telegram). That arrives as an ordinary `user_input` step. Every step change is also published as a `login.updated` event.

### Web clients in the app

For the desktop app only. Snapchat has no way in for other apps, so the desktop app runs its official web client and the core talks to that page through these routes. Without an app that asks for requests, the account reports that it needs one.

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/webhost/poll` | | `{commands: [{id, network, session, op, args?}]}`. Long poll, up to 25 seconds. A request is handed out once. |
| `POST /v1/webhost/results/{id}` | `{data?, error?}` | `204`. The answer to a request. |
| `POST /v1/webhost/events` | `{events: [{session, type, data?}]}` | `204`. What happened on a page, in order. |

### AI agents

How an agent uses this is in [ai-agents.md](ai-agents.md). The app uses these routes:

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/agent-access` | | `{enabled, level, mail, calendar, mailboxes, calendars, as_agent, as_agent_chats?, command, args}`. `level` is `accounts`, `read`, `ask` or `full`, and empty while it is off. `mail` and `calendar` are choices of their own: `off`, `read`, `ask` or `full`. `mailboxes` and `calendars` are the ids of the only ones an agent reaches, and `null` for all of them. `as_agent` says whether agents may write as an agent in every chat. It is `null` until the user chooses; then only chats with `Chat.agents` count, and `as_agent_chats` is how many there are. `command` with `args` is the MCP server an agent starts. |
| `PUT /v1/agent-access` | `{enabled?, level?, mail?, calendar?, mailboxes?, calendars?, as_agent?}` | The same. For `mailboxes` and `calendars` a list is only these, an empty one is none, and `null` is all of them, also later ones. Ids that do not exist are left out. Open requests about a mailbox that is no longer in it are declined; for a calendar all open requests about events. Without a level it keeps the one it has, or starts with `accounts`. Another level makes a new key and declines the open actions. Off removes the key and declines all open requests. |
| `GET /v1/agent-requests` | | The open requests, oldest first: `{id, action: "add" \| "remove" \| "move" \| "act" \| "calendar_add", network, flow_id?, account_id?, source?, accounts?: [{network, label?}], calendar?: {provider, email?}, act?, status, result?, error?, created_at}`. |
| `POST /v1/agent-requests/{id}` | `{status: "accepted" \| "done" \| "declined", account_id?}` | The request. For an `act`, `accepted` makes the core do it, once, and the answer is `done` with a `result` or `failed` with an `error`. For the others the core only passes the answer on: the client does the sign-in or removal itself. `409 finished` when it was already finished. |
| `GET /v1/triggers` | | `{triggers: [Trigger]}`: `{chat_id, chat, network, thread?, project?, started?, target, task?, paused?, problem?, created_at, last_at?, count?}`. What starts an agent in T3 Code when someone else's agent writes in a chat. |
| `PUT /v1/chats/{id}/trigger` | `{thread? \| project?, task?}` | The `Trigger`. Exactly one of `thread` and `project`. Saving it again ends a pause. |
| `DELETE /v1/chats/{id}/trigger` | | `204`. |
| `POST /v1/agent-app/{id}` | `{result}` or `{error}` | `204`. The answer to an `agent.app` event. `404` when nobody waits for it any more. |
| `GET /v1/agent-app/{id}/file` | | The bytes of the file that belongs to an `agent.app` event, such as `background.add`. `404` when it has none or nobody waits for it any more. |

An `act` says in the terms of the user what will happen: `{kind, network?, chat?, from?, text?, was?, file?, name?, people?, at?, seconds?, report?, event?, event_was?, rule?, work_status?}`. `text` is what will be sent, `was` the message that it changes, removes or answers.

The agent key opens only these, and `403` for everything else. The API token does not open them.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/agent/status` | | As `/v1/health`, with the `level` and those for `mail` and `calendar`. `only_some_mailboxes` and `only_some_calendars` are `true` when the user shares not all of them. |
| `/v1/agent/...` | As `/v1/...` | As `/v1/...`, for the routes in `core/internal/api/agentcalls.go`: chats, messages, media, search, contacts, labels, reminders, scheduled messages, people, groups, rules, calls, numbers, calendars, storage. `403 not_allowed` when the level is too low; for calendars that is the one of `calendar`. A mailbox or calendar that is not shared is `404`, and lists leave it out; `GET /v1/agent/mail/mailboxes` and `/v1/agent/calendar` say how many there are in `not_shared`. At level `ask`, what others can notice gives `202` with a request of `action: "act"`, finished or after 25 seconds. |
| `GET /v1/agent/tools` | | `{tools: [{name, title, description, inputSchema, annotations}]}`: the tools of the level now, as MCP lists them. |
| `POST /v1/agent/tools/{name}` | The arguments of the tool | What the tool gives. `400` with what went wrong, `404` for an unknown tool. What needs a yes gives `{request_id, status: "waiting"}` after 25 seconds: follow it with the tool `check_request`. Tools that use files on the computer are refused. |
| `POST /v1/agent/files?name=` | The bytes of a file | `{media_id, name, mime, size}`, to send with `media_id`. |
| `POST /v1/agent/app` | `{type, data}` | What the window answers. `type` is `settings.get`, `settings.set`, `chat.set`, `drafts.get`, `drafts.set`, `open`, `update.get`, `update.check`, `update.install`, `calendar.colors`, `calendar.color` (`{calendar_ids, color}`) or `transcribe` (`{message_id}`, up to 50 seconds). The two for calendars follow the level of `calendar` and give `{calendars: [{id, name, color, own}], not_shared}`, only with calendars that are shared. `504 no_window` after 20 seconds without an answer. |
| `POST /v1/agent/background` | The bytes of a picture, at most 20 MB | `{chatBackground}`, the id of the picture. The window adds it (`agent.app` with type `background.add`) and turns it on. `504 no_window` after 20 seconds without an answer. |
| `POST /v1/agent/requests` | `{action: "add", network, flow_id?}` `{action: "remove", account_id}` or `{action: "move", source?: "beeper", accounts?: [{network, label?}]}` (1 to 50 accounts, unless there is a source), or `{action: "calendar_add", calendar: {provider, email?}}` | The request, `waiting`. The same question twice gives the open request. At most 10 open, each waits 15 minutes for a first answer. |
| `GET /v1/agent/requests/{id}` | | The request, when it is finished or after 25 seconds. |

### Coding agents of T3 Code

A chat with `network: "t3code"` is a thread of a coding agent in [T3 Code](t3code.md). Writing in it is an ordinary message. The rest of what a person can do there:

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/chats/{id}/coder` | | `Coder`: `{thread_id, environment_id, project?, branch?, status, error?, control, settled, request?, plan?, queued: [{id, text}], held?, model: {provider, model, options?: [{id, value}]}, access, planning, delivery}`. `status` is `idle`, `queued`, `working`, `waiting`, `done`, `stopped` or `failed`. `control` is `false` when this account, or this browser, may only read. `request` is what the agent waits for: `{id, kind, prompt?, reason?, decisions?: [{id, label, warning?}], questions?: [{id, header?, question, options: [{value, label, description?}], multiple?, own, optional?}]}`, where `kind` is `approval`, `questions`, or `elsewhere` for what only works in T3 Code itself. `plan` is a plan that waits for a yes, in Markdown. `held` says that the queue stands still. `404` for another network. |
| `POST /v1/chats/{id}/coder` | `{do, id?, decision?, feedback?, answers?, model?, access?, planning?, delivery?}` | The `Coder`. `do` is `stop`, `decide` (`id` of the request, `decision`, `feedback?`), `answer` (`id`, `answers` by the ID of the question), `dismiss` (`id`), `settle`, `unsettle`, `model`, `access` (`approval-required`, `auto-accept-edits`, `auto` or `full-access`), `planning`, `delivery` (`steer` or `queue`: what a message does while the agent works), `build` (carry out the plan), `send-queued` and `drop-queued` (`id` of the message) or `resume-queue`. |
| `GET /v1/accounts/{id}/coder` | | What a new agent can be started with: `{name, control, projects: [{id, name, model?, worktree?}], providers: [{id, name, models: [{id, name, default?, options?: [{id, name, choices?, value?}]}]}], model?, access, worktree}`. `name` is the computer it works on. |
| `POST /v1/accounts/{id}/coder` | `{project, text, model, access, planning, worktree, client_txn_id}` | The `Chat` of the new agent. The same `client_txn_id` again starts nothing twice. |
| `GET /v1/t3code` | | `{here, away}`: whether T3 Code is open on this computer, and whether T3 Connect makes it reachable from elsewhere. Always about this computer, also when the app shows the chats of another one. |
| `POST /v1/t3code/pair` | `{read, away}` | `{address, code}` to connect the T3 Code of this computer with `POST /v1/logins`. The code works once, for five minutes. With `read` it only gives access to look. |

A browser that opens a normal computer can only read here: `403 not_from_here` for everything that lets an agent work, a message in the chat included. The last two routes are not open to a browser at all.

### Hands-free

How people use this is in [hands-free.md](hands-free.md). The app uses these routes. A browser gets `GET` and `PATCH /v1/handsfree`, `names`, `turn`, `answers` and `jobs`, and only from an always-on Atrium. That one has `cloud: true` in its settings and refuses the ones for agents, the phone and its notifications (`400`). It also takes `zone`, the time zone of the browser such as `Europe/Amsterdam`, and `ai_model` and `transcribe_model`, in `PATCH` and in `turn`.

| Route | What it does |
| --- | --- |
| `GET /v1/handsfree` | The settings: `{lang, confirm, messages, ai, names, agents, project, phone, port, address, push, push_server, push_topic, push_messages, push_text, key, listening, problem, t3}`. `lang` is empty to follow the app. `t3` says whether T3 Code is on this computer. |
| `PATCH /v1/handsfree` | Change any of the settings above, up to `push_text`. `app_lang` tells which language the app has. Returns them all. |
| `POST /v1/handsfree/key` | A new key for the phone. The old one stops working. Returns the settings. |
| `POST /v1/handsfree/turn` | One turn of a conversation: `{text, client, heard?, job?, commands?, chat?, mail?}` gives `{say, end, ask, chat_id, run?, open?, open_mail?}`. `client` keeps conversations apart. `heard` is the `id` of the last `handsfree.say` that was said out loud, so that "this" is about it, and `job` makes an agent's work the subject. A window also sends `commands: [{id, label, keywords?}]`, what it can do now, and the `chat` or `mail` that is open. It then does what the answer asks: `run` is the id of one of those commands, `open` a chat and `open_mail` a mail to show. `say` can be empty then. An empty `text` tells the news. The text `@new` starts a conversation that a notification asked for: it waits up to 8 seconds and tells only what came in during the last ten minutes and nobody heard or read. With nothing to tell, or while such a conversation of this `client` is going on, `say` is empty and `end` is true. After `@new` an empty `text` ends the conversation, and `@end` always does. `ask` is `yes` for a yes or no, `text` for words, or empty. |
| `POST /v1/handsfree/answers/{id}` | The answer to a `handsfree.ask`: `{result: {text}}` or `{error}`. Only on an always-on Atrium without an AI key. A `turn` with `helper: true` says that this browser can ask a computer. `404` when nobody waits for it any more. |
| `GET /v1/handsfree/names` | `{names, share}`: the names of the latest chats, for speech recognition. `share` says that the person lets them go to the AI service. |
| `GET /v1/handsfree/projects` | `{projects: [{id, title}]}` of T3 Code |
| `GET /v1/handsfree/jobs` | `{jobs}`: the work that agents got by voice. A job that is `waiting` has `questions: [{text, options?: [{label, about?}], many?, strict?}]` when the agent asks something. |
| `DELETE /v1/handsfree/jobs/{id}` | Take one off the list. The agent itself goes on. |
| `POST /v1/handsfree/check` | Look whether `address` leads to this Atrium |
| `POST /v1/handsfree/push` | Send a test notification |

**For a phone** the core opens a second listener when `phone` is on: `127.0.0.1`, on `port`, for a tunnel of your own. It knows none of the routes in this document, only these:

| Route | What it does |
| --- | --- |
| `GET /` | The hands-free page |
| `GET /api/hello` | `{app: "atrium", id}`, without a key. `id` is new on every start. |
| `POST /api/turn` | A turn as above, with `Authorization: Bearer <key>`. The answer also has `next`: `listen` or `end`. An error has a sentence in `say` too, so a shortcut can always speak it. |
| `GET /api/news?after=<id>` | Waits up to 25 seconds for news: `{last, news: [{id, kind, say, chat_id?, job_id?, at}], lang}` |

### Accounts from another app

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/import/beeper` | | `{id, url}`. Open `url` in a browser: the person approves Atrium in Beeper there. `422` when Beeper does not answer on this computer. |
| `POST /v1/import/beeper/{id}/wait` | | `{ready, accounts: [{network, name, label?, phone?, username?}]}`. Long poll of 25 seconds; call again while `ready` is false. `network` is empty when Atrium does not know it. `422` when it was refused or took over 5 minutes. |
| `DELETE /v1/import/beeper/{id}` | | `204`. |

### People and new chats

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/accounts/{id}/people` | | List of `Person`: `{id, name, handle?, avatar_url?, contact_id?, chat_id?, admin?, is_me?}`. People this account knows. |
| `POST /v1/accounts/{id}/people/find` | `{identifier}` | One `Person`. `identifier` is a phone number, username or email address, 1 to 200 characters. `404` when nobody is found. |
| `GET /v1/accounts/{id}/people/search` | query `q`, at least two letters | List of `Person` found by name on the network itself, beyond the address book. Empty on a network that cannot search. |
| `POST /v1/accounts/{id}/chats` | `{person_id}` | The `Chat` (existing or new) with that person. |
| `GET /v1/accounts/{id}/spaces` | | List of `Space`: `{id, name, on}`. Places with many chats, such as Discord servers. Empty on a network without them. |
| `PUT /v1/accounts/{id}/spaces/{space}` | `{on: bool}` | The new list. Brings the chats of a place in (they follow in the background, under low priority) or removes them here. Nothing changes on the network. |
| `GET /v1/accounts/{id}/groups` | | List of `GroupSpec`: `{type, name_needed, name_used, min_people, max_people?}`. The kinds of group this network lets you create. |
| `POST /v1/accounts/{id}/groups` | `{type, name?, people: [person_id]}` | The new `Chat`. |
| `POST /v1/accounts/{id}/invites` | `{link}` | An `Invite`: `{name, topic?, members?, channel?, joined?, approval?}`. What an invite link of WhatsApp or Telegram leads to, without joining. `joined` is set when the account is in it already, `approval` when an admin has to let people in. |
| `POST /v1/accounts/{id}/join` | `{link}` | `204`. Joins that group or channel, or asks to. The chat follows as an event. |

### Chats

`GET /v1/chats` takes `filter` (`inbox` is the default, `unread`, `later`, `archived` or `all`), `network`, `limit` (default 200, at most 1000) and `cursor`. It answers `{chats, next_cursor?}`. Pinned chats come first, then by last activity. Use `next_cursor` as `cursor` for the next page.

`Chat.kind` is `dm`, `group` or `status`. A `status` chat holds the status updates (stories) of everyone on an account, one message per update; show it apart from the conversations. `POST /v1/chats/{id}/read` with `receipt: false` looks at them without telling the people who posted them.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/chats/{id}` | | The `Chat`. |
| `PATCH /v1/chats/{id}` | Any of `archived`, `pinned`, `low_priority`, `mentions_only`, `agents` (booleans), `muted_until`, `snoozed_until` (ms, `-1` mutes for ever, `null` clears), `done_at` (the time in ms of the last message that needs no answer, `null` clears) and `custom_title` (at most 100 characters, empty clears). `network_title` in the answer is the name on the network, when `custom_title` stands in its place. Unknown fields are refused. With `mirror: true` a change of `pinned` or `muted_until` is repeated on the network, where it can be. | The `Chat`. |
| `PATCH /v1/chats` | `{ids, patch}`: up to 5,000 chat IDs and a patch with the same fields as above. | `{results: [{id, ok, error?}]}`. All chats are changed in one transaction, a chat that does not exist gets `error: "not_found"`. The change goes out as `chats.updated` events (500 chats each), not one event per chat. Local state only, unless the patch has `mirror: true` and there are at most 20 chats. |
| `POST /v1/chats/{id}/read` | optional `{receipt: false}` | The `Chat`. With `receipt: false` the other side is not told you read it. |
| `POST /v1/chats/{id}/unread` | optional `{mirror: true}` | The `Chat`. |
| `POST /v1/chats/{id}/history` | | `{added, more}`. Asks the network for one batch of messages from before the oldest one that is stored, and waits for it (up to 45 seconds: WhatsApp asks the phone). `more` is `false` when the network has nothing older. |
| `GET /v1/history` | | `{networks: [HistoryImport]}`: how far the import of all older messages is, for each network with chats. `HistoryImport` is `{network, source, state, chats, done, messages, waiting, ask_phone?, chat?}`. `source` is where the older messages are: on the user's `phone` (WhatsApp), all `here` on this computer (Signal), or at the `network`. `state` is `idle`, `running`, `phone` (who is asked does not answer), `offline`, `full` (the disk is) or `done`. `chats` counts the direct and group chats, without the channels of servers and workspaces, and `done` the ones with nothing more to get; `messages` is what is here and `waiting` what WhatsApp left on this computer and can still be added to a chat. The answer also has the fields of WhatsApp itself, for apps from before there was more. |
| `POST /v1/history` | `{network?, run, ask_phone?}` | Starts or pauses the import of a network, or of WhatsApp without `network`. Without `ask_phone` WhatsApp only takes what is on this computer already; with it, WhatsApp shows a notification on the phone for every 50 messages. A network that has the messages itself is asked one page at a time, with a pause in between. Answers like `GET`. It goes on after a restart, and ends when nothing more can come in. While it runs, `history.updated` (WhatsApp) and `history.network` (the others) events carry its `HistoryImport`. |
| `GET /v1/style?chat_id=…&about=…` | | `{chat_id?, style, rules, note, similar?, general?}`: how the person writes in this chat, or in all chats without `chat_id`. `style` has counts, percentages and `examples: [{before?, sent}]`; `rules` says the same in sentences. `similar` has what they wrote before in a situation like `about`. `general` is there when the chat has fewer than 20 messages of the person, or for its `note`. |
| `POST /v1/style/check` | `{chat_id?, messages: [text]}` | `{fits, known, remarks}`: what stands out in a draft, compared with how the person writes. `known` is `false` with too few messages to tell. |
| `PUT /v1/style` | `{chat_id?, note}` | The same. What the person says about how they write, at most 1500 characters; empty forgets it. |
| `GET /v1/stats/chats?chat_id=…` | | `Stats` of one conversation; repeat `chat_id` for a person on more networks. For a direct chat `visits` is how often the other person was in it at the least, `visits_week` how often in the last seven days and `last_visit` when that was last. |
| `GET /v1/stats/years/{year}` | | `{year, years, all, people, groups, people_count, group_count}`: the `Stats` of a year on the computer's clock, or of everything for `0`, with the 25 people and 25 groups with the most messages. |
| `GET /v1/stats/years/{year}/story` | | What stands out in that year, for Wrapped (`YearStory` in `core/internal/model`): the days, the week by hour, the person of each month, the longest talk, a comeback, a fixed moment of the week, who came closer, own and borrowed words, and `habits` beside those of the people the user writes with. What there is too little of is left out, and so is what needs older messages that are not in Atrium. |
| `POST /v1/chats/{id}/typing` | `{typing: bool}` | `204`. Does nothing when the network has no typing indicators. |
| `POST /v1/chats/{id}/prepare` | | `204`, at once. Gets the chat ready for a first message in the background: tries the connection and, on WhatsApp, asks which devices the people in it have. Call it when a chat is opened. The other side does not notice, and calling it often does no harm. |
| `POST /v1/chats/{id}/viewing` | `{viewing: bool}` | `204`. Says that the user looks at this chat, or no longer does. WhatsApp, Messenger and X only tell who is typing while a chat is open; the user shows as online there meanwhile. Repeat it every 30 seconds: after 75 seconds without a word it ends. A thread of T3 Code is followed step by step meanwhile. Other networks ignore it. |
| `POST /v1/here` | `{here: bool, screen?: string}` | `204`. Says that somebody uses this computer, or no longer does. When `stay_online` is on (`PUT /v1/typed`), the accounts on WhatsApp and Messenger are online meanwhile, also without an open chat; otherwise it does nothing. Repeat it every 30 seconds: after 75 seconds without a word it ends. `screen` is a name that a window made up for itself: with more of them, only the last one that leaves counts. |
| `PUT /v1/chats/{id}/labels` | `{labels: [label_id]}` | The `Chat`. Replaces the labels. |
| `GET /v1/chats/{id}/receipts` | | List of `Receipt`: `{chat_id, person_id, name, avatar_url?, read_up_to, read_at?}`. How far each person has read, and when they read that message. |
| `GET /v1/chats/{id}/typed` | | List of `Typed`: `{id, chat_id, name, voice?, from, to}`. Who began to write and sent nothing, oldest first, at most the newest 500. `from` and `to` are the first and the last sign of typing, `voice` is set for a recording. Empty while it is off. |
| `GET /v1/chats/{id}/export` | query `format=txt` (default) or `json` | The whole chat as a file, streamed. `json` is `{"chat": {...}, "messages": [...]}`. |
| `GET /v1/chats/{id}/members` | | List of `Person`. The user comes first, then admins, then by name. |
| `POST /v1/chats/{id}/members` | `{person_id}` | The `Chat`. Needs `capabilities.invite`. |
| `DELETE /v1/chats/{id}/members/{person}` | | The `Chat`. Needs `capabilities.remove_members`. |
| `PUT /v1/chats/{id}/members/{person}/admin` | `{admin: bool}` | The `Chat`. Makes a member admin, or takes that back. Needs `capabilities.set_admins`, and the network refuses it when the user is no admin. |
| `POST /v1/chats/{id}/invite-link` | `{reset?: bool}` | `{link}`: the link to join the group with. With `reset` the network makes a new one and the old one stops working. Needs `capabilities.invite_link`. |
| `GET /v1/chats/{id}/join-requests` | | List of `Person`: who asked to join the group and waits for an admin. Needs `capabilities.join_requests`. |
| `PUT /v1/chats/{id}/join-requests/{person}` | `{accept: bool}` | The `Chat`. Lets this person in, or not. |
| `PUT /v1/chats/{id}/topic` | `{topic}` | The `Chat`. Changes `Chat.topic`, the description that everyone in the group sees; at most 2048 characters, empty removes it. Needs `capabilities.set_topic`. |
| `POST /v1/chats/{id}/rename` | `{name}` | The `Chat`. Needs `capabilities.rename`; the name is 1 to 100 characters. |
| `PUT /v1/chats/{id}/avatar` | The image as the raw body (PNG, JPEG, GIF or WebP, up to 8 MB) | The `Chat`. Sets the group photo. Needs `capabilities.set_avatar`. |
| `DELETE /v1/chats/{id}/avatar` | | The `Chat`. Removes the group photo. Needs `capabilities.set_avatar`. |
| `POST /v1/chats/{id}/leave` | | `204`. Needs `capabilities.leave`. |
| `POST /v1/chats/{id}/accept` | | The `Chat`. Accepts a message request (`request: true`). |
| `POST /v1/chats/{id}/block` | `{block: bool, report: bool}` | The `Chat`. Needs `capabilities.block`, and `report` needs `capabilities.report`. With `capabilities.no_unblock` a block can only be undone in the network's own app. |
| `POST /v1/chats/{id}/disappearing` | `{seconds}` | The `Chat`. `0` turns it off, other values must be in `capabilities.disappearing`. |
| `DELETE /v1/chats/{id}` | | `204`. Needs `capabilities.delete_chat`, otherwise remove it only here or archive it. With `?both=true` it also goes away for the other person of a direct chat, which needs `capabilities.delete_for_both`. |
| `POST /v1/chats/{id}/remove` | | `204`. Removes the chat with its messages and files from this core only, on any network; the network is not told. It sends `chat.removed`. Older messages do not come back, also not with an import. A new message shows the chat again, with only what came after, and so does `POST /v1/accounts/{id}/chats`. |

The `export` route writes headers first. If it fails halfway the connection is aborted, so a client never mistakes half a file for a whole one.

### Read-only chats, forwarded messages and contacts

- `Chat.read_only` is `true` when the user may not write there (a channel, or an announcement group where only admins post). Sending answers `400`; the composer should show one line instead. `capabilities.react` is `false` when reactions are closed too.
- `Chat.community` is the name of the community a group is in, on WhatsApp. It is left out when the group has the same name, such as the announcements of a community.
- `Chat.in_community` is that community itself: `{id, name, avatar_url?}`. All groups of a community have the same `id`, the announcements too.
- `Chat.agents` is `true` where the user let their AI agent write as an agent before `as_agent` of `/v1/agent-access` was there for all chats. It only counts while that is `null`, and the app does not set it any more. On the agent routes `agents` says what counts now. Where an agent may not write as an agent, those routes refuse the mark (`400 no_agents_here`), and an agent can change neither.
- `Message.agent` is `true` when an AI agent wrote it as itself. On the network the text starts with a line `🤖 Agent`; `text` leaves it out. Send with `agent: true` to add it.
- `Message.forwarded` is `{from?}` for a forwarded message; `from` is the original sender or chat when the network tells it. `text` holds the forwarded text only.
- `Message.contacts` is a list of shared contact cards `{name, org?, phones: [{number, label?, digits}], emails?}` and the message has `kind: "contact"`. To start a chat with a number use `POST /v1/accounts/{id}/people/find` with the number, then `POST /v1/accounts/{id}/chats`.
- `Message.buttons` are the buttons of a bot (Telegram): `[{id, label, row, kind, style?, url?, text?}]`. `kind` is `press` (send it with `POST /v1/messages/{id}/press`), `link` (open `url`), `copy` (copy `text`) or `other`, for what only the network's own app can do.
- `Message.invite` is an `Invite` to a group (WhatsApp), with the words of the sender in `topic` and the time it ends in `until`.
- `kind: "view_once"` is a photo, video or voice message that opens once. Networks do not send its content to linked devices, and Atrium does not keep it: the message only says that it is there.
- `kind: "call"` is a call that is over, in `Message.call`: `{video?, group?, result?, seconds?}`. `result` is `answered`, `missed`, `declined`, `busy`, `elsewhere` or `failed`, and left out when the network does not tell. `sender` is who called. Only a missed call, or one without a result, counts as unread. See [Calls](#calls).
- `GroupSpec.avatar_used` says whether the network takes a photo when a group is created; set it afterwards with `PUT /v1/chats/{id}/avatar`.

### Sending

All send routes return the new `Message`, first with `status: "pending"`. The final status arrives as a `message.upserted` event. Common optional fields, on every send route: `reply_to` (message ID in the same chat; with `capabilities.reply_privately` a direct chat can also quote what that person wrote in a group on the same account, and `Message.reply_to.chat_id` then names the group), `thread_root` (needs `capabilities.threads`), `mentions: [{person_id, name}]` and `client_txn_id`.

| Route | Body | Notes |
| --- | --- | --- |
| `POST /v1/chats/{id}/messages` | `{text, link_card?}` | Text must not be empty and must fit `capabilities.max_text_length`. With `link_card` the core gets the page of the first link in the text and puts its title, description and picture in `Message.previews`, in a `message.upserted` event. The message waits at most 4 seconds for it. Only `https` addresses on the internet (`http` becomes `https`); without a card the message goes as it is. |
| | `{media_id, text?, sticker?, view_once?}` | Sends a file the core already has, such as a sticker, with `text` as caption. A sticker goes as a picture when the network has no stickers. |
| | multipart form | A file. See below. Needs `capabilities.attachments`. |
| `POST /v1/chats/{id}/polls` | `{question, options: [text], multiple?}` | 2 or more distinct options up to `poll_max_options` (12 when not set), each at most 100 characters. Without `capabilities.polls` the poll goes as a text message: the question, then the options as a numbered list. |
| `POST /v1/chats/{id}/location` | `{lat, lng, name?}` | Without `capabilities.location` it goes as a text message with a map link, under the name when there is one. |
| `POST /v1/chats/{id}/contacts` | `{contacts: [{name, org?, phones: [{number, label?}], emails?}]}` | 1 to 50 contacts, each with a number or address. With `capabilities.contacts` they go as a contact file (vCard) with the numbers below it, otherwise as text. |
| `POST /v1/messages/{id}/forward` | `{chat_id, client_txn_id?}` | Copies a message to another chat, on any network. Polls and system lines cannot be forwarded. A location becomes a map link when the target has no locations, and a contact goes as with `/contacts`. |

`GET /v1/places?q=...&lang=nl` looks up an address or the name of a place for that, at least two letters, and gives at most 6 of `{name, detail?, lat, lng}`, the best first. The core asks [Photon](https://photon.komoot.io), so only call it when a person presses Search, not for every letter. `502` with code `offline` when it does not answer. AI agents cannot call it.

A message does not fail because the account happens to have no connection: it stays `pending` for up to 5 minutes and goes out when the account is back, in the order of the chat. When it did fail, `POST /v1/messages/{id}/retry` sends it again, and so does the same request with the same `client_txn_id`. It keeps its ID, and WhatsApp shows it once even when the first attempt arrived after all.

**File upload.** `POST /v1/chats/{id}/messages` with `Content-Type: multipart/form-data`. One part named `file` (its file name and content type are used) and optional text parts: `caption`, `reply_to`, `thread_root`, `client_txn_id`, `mentions` (JSON), `voice` (`true`), `sticker` (`true`), `gif` (`true`, for a video that loops without sound), `view_once` (`true`), `duration_ms`, `width`, `height` and `waveform` (JSON array of at most 256 numbers from 0 to 1024). Without `capabilities.voice` or `capabilities.stickers` the file goes as an ordinary file. WebM voice recordings are converted to Ogg Opus. With `capabilities.gif_video` a GIF should go as an MP4 with `gif`. A photo or video of a kind that the network does not take, such as a GIF picture on WhatsApp, goes as a document. A JPEG with an EXIF rotation is turned upright and loses its EXIF data, also when it is sent with `media_id` or forwarded; `width` and `height` are then those of the turned photo.

**View once.** With `view_once` the other person can open the file once. `capabilities.view_once` lists the kinds that can (`image`, `video`); another file, or a chat without it, answers `400` and is not sent. With `capabilities.view_once_plain` (Signal) the file goes without a caption and is not a reply. The answer is a message of `kind: "view_once"` without the file. The core removes the file once the network has it, unless `GET /v1/keep` says that such messages are kept.

### Messages

`GET /v1/messages` needs `chat_ids` (1 to 20 IDs, comma separated), and takes `before` (a timestamp, to page back) and `limit` (default 50, at most 200). It answers `{messages, has_more, has_newer}` with the newest `limit` messages before `before`, oldest first. To page back, use the `timestamp` of the first message as `before`. `after` (a timestamp) gives the oldest `limit` messages after it, to page forward with the `timestamp` of the last one. `around` (a timestamp) gives about half of `limit` (default 100) before that moment and the rest from it on. Use one of the three. `has_more` says there are older messages than these, `has_newer` newer ones. Several chat IDs give one merged timeline.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/messages/{id}` | | The `Message`. |
| `PATCH /v1/messages/{id}` | `{text}` | The edited `Message`. Only your own, needs `capabilities.edit`. `400` when it is older than `capabilities.edit_seconds`. |
| `DELETE /v1/messages/{id}` | | `204`. Only your own, needs `capabilities.delete`. `400` when it is older than `capabilities.delete_seconds`. With `capabilities.delete_for_me` it only goes away on the devices of this account. Deleting twice is fine. |
| `GET /v1/messages/{id}/edits` | | List of `{text, replaced_at}`, the earlier versions. |
| `GET /v1/messages/{id}/deleted` | | The deleted or view-once `Message` with what it said, and `deleted_at`: when it was kept. `404` when nothing is kept. |
| `DELETE /v1/messages/{id}/deleted` | | `204`. Removes what is kept of it, with its earlier versions. |
| `GET /v1/messages/{id}/reads` | | List of `{person_id, name, avatar_url?, read_at?}`: who has read the message, latest first. `read_at` is left out when it is known that they read it but not when. |
| `GET /v1/messages/{id}/deliveries` | | `{complete, people: [{person_id, name, avatar_url?, delivered_at}]}`: who in a group got your message, latest first. WhatsApp only. With `complete` whoever is missing did not get it yet; without it nothing is known about them, as with messages from before Atrium kept this. Someone can have read a message without being in this list. |
| `GET /v1/messages/{id}/thread` | | The messages of the thread. |
| `POST /v1/messages/{id}/reactions` | `{key}` | The `Message`. `key` is an emoji, at most 64 bytes, or the key of a reaction that is there already. An emoji that a network has as a picture is `emoji:<media ID>:<name>`: show `/v1/media/<media ID>`. Needs `capabilities.react`, and with `capabilities.reactions` one of those. |
| `DELETE /v1/messages/{id}/reactions/{key}` | | The `Message`. URL-encode the emoji. |
| `POST /v1/messages/{id}/vote` | `{answers: [option_id]}` | The `Message`. At most `max_choices` answers. An empty list takes the vote back. |
| `POST /v1/messages/{id}/press` | `{button}` | `204`. Presses a button under the message of a bot: an `id` of `Message.buttons` with `kind: "press"`. What the bot answers comes as a message, or as a change of its message. |
| `POST /v1/messages/{id}/join` | | `204`. Joins the group of `Message.invite`. The chat follows as an event. |
| `POST /v1/messages/{id}/refresh` | | The `Message`, with fresh poll results. |
| `PUT /v1/messages/{id}/bookmark` | | The `Message`, with `bookmarked_at`. |
| `DELETE /v1/messages/{id}/bookmark` | | The `Message`, without it. |
| `PUT /v1/messages/{id}/transcripts/{media}` | `{text}` | The `Message`, with this text as `transcript` of the attachment with id `media`. The app makes the text, the core keeps it and finds it in search. Empty when nobody speaks. `404` when the message has no such recording. |
| `GET /v1/bookmarks` | | List of bookmarked `Message`. |

A `Chat` has `last_message?`, with `agent: true` when an AI agent wrote it as itself, and, when somebody reacted after that message, `last_reaction?`: `{sender_name, is_me, key, text, timestamp}`, with the start of the message that was reacted to as `text`. A reaction does not change `last_activity_at`.

A `Message` has `id`, `chat_id`, `account_id`, `network`, `sender: {id, name, is_me, avatar_url?}`, `timestamp`, `order` (which of two messages with the same `timestamp` came first; only compare it then), `kind` (`text`, `media`, `poll`, `location`, `contact`, `view_once`, `call`, `notice` or `system`), `text`, `html?`, `attachments`, `reply_to?` (`{id, chat_id?, sender_name, text, attachment?}`, with the first file of that message), `reactions` (each with `people`: who reacted), `edited_at?`, `deleted?`, `kept?` (of a deleted or view-once message: `/deleted` has what it said), `status` (`pending`, `sent`, `delivered`, `read` or `failed`; in a group `read` means that everyone has read it), `error?`, `client_txn_id?`, `poll?` (each option has `votes`, `voters` with the names, and `people?`: who voted, as `{id, name, avatar_url?, me, voted_at}`, as far as the network tells), `location?`, `call?`, `previews?`, `thread_root?`, `thread_count?` and `bookmarked_at?`. Search and bookmark results also carry `chat_title`.

An `Attachment` is `{id, kind: "image" | "video" | "audio" | "file" | "sticker", mime, name, size?, width?, height?, duration_ms?, pages?, gif?, voice?, waveform?, transcript?, url, state?, retry_ref?, why?, cover_url?, cover_id?}`. `pages` is how many pages a document has and `gif` marks a video that loops without sound, when the network said so. `transcript` is what is said in a recording, once it was turned into text. `state` is left out for a stored file. Otherwise, except for a file that got lost (below), `id` and `url` are empty: `"queued"` comes in soon, `"on_demand"` is over 25 MB or old and waits until it is asked for, `"failed"` could not be fetched, `"gone"` is not on the servers and not on the phone anymore, `"too_large"` and `"low_disk"` were refused. A `failed` file has `why: "phone_silent"` when the phone did not answer. `retry_ref` goes to `POST /v1/messages/{id}/retry-media`. Only WhatsApp, Snapchat and Instagram stories have the first four for new messages; other networks download everything at once. From those, the import of all older messages (`POST /v1/history`) leaves files over 1 MB `on_demand`: `retry-media` then fetches the page of history that has the message, and what waits in the messages around it, up to 10 MB each, comes along.

The photo or video of an Instagram story is `"on_demand"` until the viewer asks for it with `retry-media`. Loading it ahead does not mark it as seen. Its `cover_url` is a small picture that works from the start, also with `?w=`. The core fetches it at the first request, which can take a moment, and answers `404` when it is not to be had. Ask for only a few covers at a time as they approach the screen, so the open story has a connection available. `cover_id` is the stored file after that.

A stored file that is gone from the disk, for example after a move to another computer without the media folder, keeps its `id` and `url`. On WhatsApp it can be fetched again. On Instagram it is `"on_demand"` and `retry-media` fetches the page of history that has the message, one page at a time. On other networks it is `"gone"` without a `retry_ref`. When the file is back, the state is removed. The picture of a link card that is gone is left out of the preview.

### Media

`GET /v1/media/{id}` serves a stored file, with range requests. The ID is the SHA-256 of the content, so the answer never changes and is cached for a year (`ETag` is the ID, so a revalidation is answered with 304). `?w=<pixels>` asks for a thumbnail of a JPEG or PNG: the width is rounded up to 64, 128, 256, 512, 768 or 1024, and the thumbnail is made once and cached on disk. It is a JPEG at quality 82; a PNG stays a PNG, unless it is an opaque photo that is less than half the size as a JPEG. A photo that is not wider than that, has an EXIF rotation, is too large to decode safely (24 megapixels) or is not a JPEG or PNG is served as the original, and so is one whose thumbnail would not be smaller. The thumbnails the app asks for are made ahead for photos that come in, and slowly for recent ones while nothing else happens. A file that was stored without a type gets the type of its bytes, when that is a picture, video or audio. Only images, audio and video are shown inline. Anything else (SVG and HTML in particular, since they come from strangers) is sent as `application/octet-stream` with `Content-Disposition: attachment`. Every response has `Content-Security-Policy: default-src 'none'; sandbox`.

**Posters of videos and PDFs.** `?w=<pixels>` of a video or PDF answers its poster as a JPEG at most that wide (rounded up as above), or `404` while it has none. The core cannot read these, so a client draws the first frame or page and sends it once with `PUT /v1/media/{id}/poster`: body `image/jpeg`, at most 1 MB and 4096 pixels on a side. The core decodes it and encodes it again, at most 1024 wide. Answers `204`; `400` when the file is not a video or PDF or the body is not such a JPEG, `404` when the file is not stored, `413` when it is too large. A poster is sealed the way its file is, is removed with it, and counts in `GET /v1/storage`. To read a video into a canvas, load it with `crossOrigin="anonymous"`: media answers the CORS headers to the allowed origins, as every route does.

**File limits.** A file is kept up to 2 GiB (2,147,483,648 bytes), in both directions, or the network's own limit when that is lower (`capabilities.max_file_size`, 0 when the network does not say). A file over the limit is refused: sending answers `413` with code `too_large` and a message that names both sizes; a received one stays in the chat as an attachment with `state: "too_large"`. Downloads by themselves also stop while less than 2 GiB of disk space is free (the free space is kept, whatever the size of the file): sending answers `507` with code `low_disk`, and a received file shows `state: "low_disk"`. Nothing that is already stored is removed to make room. `ATRIUM_MAX_FILE_MB` and `ATRIUM_MIN_FREE_MB` change the two numbers. `ATRIUM_MAX_MEDIA_MB` limits all files together (off by default) and gives the same `low_disk`.

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/messages/{id}/retry` | | The `Message`, `pending` again. Only your own; one that did not fail is left alone. |
| `POST /v1/messages/{id}/retry-media` | `{ref}` (the `retry_ref` of the attachment) | The `Message`, with the file stored or, on WhatsApp, for an Instagram story, for a lost Instagram file and for one that an import left, `queued`: a `message.upserted` event follows when it is here. `413`/`507` when it is still too large or there is still too little room; `410` (code `gone`) when the download cannot be started again from here (Atrium was restarted since, or more than 200 later files were refused): open the file in the network's own app. |

A received file is written to disk while it downloads and stops at the limit, so a huge file never fills the disk or the memory. Where a network connector only offers whole files in memory (`DownloadMedia`, used to send a stored file), the size is checked first, so at most 2 GiB is held at once; that is the remaining limit.

### Contacts and search

A contact is one person, merged across networks: `{id, display_name, avatar_url?, identities: [{account_id, network, remote_id, name, handle?, avatar_url?, photo_at?}]}`.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/contacts` | query `q`, `limit` (default 500, at most 1000) | List of `Contact`, by name. `q` matches names and handles. |
| `GET /v1/contacts/{id}` | | The `Contact`. |
| `PATCH /v1/contacts/{id}` | `{display_name}` | The `Contact`. At most 100 characters, empty goes back to the network name. |
| `POST /v1/contacts/merge` | `{contact_ids: [a, b, ...]}` | The merged `Contact`. At least two different, existing contacts. |
| `POST /v1/contacts/{id}/unmerge` | `{account_id?, remote_id}` | `{contact, split}`: what is left and the new contact. |
| `PUT /v1/contacts/{id}/photo` | `{account_id?, remote_id?}` | The `Contact`, with the photo of that account. Without `remote_id` Atrium chooses again. The chosen account has `photo_at` in `identities`, the time of the choice in milliseconds. |
| `GET /v1/contacts/suggestions` | | List of `{id, contact_ids: [a, b], reason}`. |
| `POST /v1/contacts/suggestions/{id}/dismiss` | | `204`. |
| `GET /v1/search` | query `q`, `limit` (default 30, at most 100), `chat_ids`, `contacts` (default true) | `{chats, contacts, messages}`. Set `contacts=false` to skip the contact lookup and return an empty contacts list. Messages are also found by what is said in their voice messages. |

Everybody in a group is a contact too. When there are more contacts than `limit` and there is no `q`, those with a direct chat go first.

Search reads filters from `q`: `from:sanne`, `in:whatsapp`, `has:photo` (also `video`, `audio`, `file`, `link`), `before:2026-01-31` and `after:2026-01-31`. Put values with spaces in double quotes. Anything else is plain text. With `chat_ids` (at most 20) only messages of those chats are searched and `chats` and `contacts` are empty. Closing the connection stops the search.

`GET /v1/shared` lists what was shared in all chats, newest first: `kind` is `media`, `files` or `links`, with `q` (words in the name of the file, the text, the person or the chat), `network`, `account_id`, `chat_ids` (at most 20, comma separated), `limit` (default 60, at most 200) and `cursor`. The answer is `{messages, next_cursor}`; `next_cursor` is empty at the end. A file that is not here yet is in it, with its `state`. With `chat_ids` it lists those chats only, also a hidden one: `q` then does not look at the name of the chat, and `links` also has messages with a link preview. An address without `https://`, such as `example.com`, is a link too, as for `has:link`.

### Calls

Voice and video calls with one person, where `capabilities.call` and `capabilities.video_call` of the chat are `true`: direct chats on WhatsApp and Telegram.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/calls` | | List of `Call`: the calls that ring or are going on. |
| `GET /v1/calls/history` | query `missed=true`, `q`, `network`, `limit`, `cursor` | `{messages, next_cursor}`: the calls that are over, newest first, as `Message` with `chat_title`. |
| `POST /v1/chats/{id}/call` | `{client, video?}` | The `Call`. It rings at the other person. `409 in_call` when this client has a call already. |
| `POST /v1/calls/{id}/answer` | `{client}` | The `Call`. `409 call_elsewhere` when another client was first, `410 call_over` when it is over. |
| `POST /v1/calls/{id}/hangup` | `{client}` | `204`. Hangs up, or declines a call that rings. |
| `PATCH /v1/calls/{id}` | `{client, muted?, camera?, screen?}` | `204`. Tells the other person that the microphone or the camera is on or off, or that the picture is a shared screen. A screen goes in the place of the camera, so send `camera: true` with `screen: true`. |
| `GET /v1/calls/{id}/media` | query `client`, `acked` | What came in since the last time, as frames. It waits up to 10 seconds, so ask again right away. A client that stops asking for 20 seconds has hung up. |
| `POST /v1/calls/{id}/media` | query `client`, frames | `204`. At most 4 MB. |

`client` is a name of 8 to 64 characters that an app makes up when it starts. The app that called or answered has the sound; for the others the call is only something that is going on.

A `Call` is `{id, account_id, network, chat_id?, name, avatar_url?, video, outgoing, state, reason?, media, client?, created_at, started_at?, peer_muted, peer_video, peer_rotation?}`. `state` is `ringing`, `connecting`, `active` or `ended`. With `media: "frames"` (WhatsApp) sound and picture go through the core. With `"webrtc"` (Telegram) the app connects to the other person itself and only the signals for that go through the core; `acked` is the number of the last signal that arrived.

A frame is one byte for its kind, one for flags (`1`: a key frame), the length and a stamp (4 bytes each, big endian) and the content. `core/internal/calls/frame.go` has the kinds.

### Labels, reminders and scheduled messages

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/labels` | | List of `Label`: `{id, name, color, icon, position, hide_from_inbox, hours?, snoozed_until?}`. |
| `PUT /v1/labels/{id}` | A `Label` without `id`. | The `Label`. You choose the `id` (letters, digits, `_`, `-`, at most 64), so repeating the request changes nothing. `name` at most 40 characters, `color` like `#4F46E5`, `hours: {days: [0..6], from: "09:00", to: "17:00"}` (0 is Sunday; `to` earlier than `from` runs past midnight). |
| `DELETE /v1/labels/{id}` | | `204`. |
| `GET /v1/reminders` | | List of `Reminder`: `{id, chat_id, message_id?, note?, at, if_no_reply, created_at, chat_title?, text?}`. |
| `PUT /v1/reminders/{id}` | `{chat_id, message_id?, note?, at, if_no_reply?}` | The `Reminder`. `at` within the next year, note at most 500 characters. With `if_no_reply` the reminder is dropped when an answer arrives first. |
| `DELETE /v1/reminders/{id}` | | `204`. |
| `GET /v1/scheduled` | | List of `Scheduled`: `{id, chat_id, text, reply_to?, thread_root?, mentions?, send_at, cancel_on_reply, created_at, error?}`. `error` is a reason, or one of two states: `sending` (being handed to the network now) and `interrupted` (the program ended while it was being sent, so it may or may not have gone out; it is never sent again by itself, the person chooses `POST /v1/scheduled/{id}/send` or `DELETE`). |
| `POST /v1/chats/{id}/scheduled` | `{text, send_at, client_txn_id, cancel_on_reply?, reply_to?, thread_root?, mentions?}` | The `Scheduled`. The `client_txn_id` becomes its `id`. `send_at` within the next year. |
| `PATCH /v1/scheduled/{id}` | `{text?, send_at?}` | The `Scheduled`. |
| `DELETE /v1/scheduled/{id}` | | `204`. |
| `POST /v1/scheduled/{id}/send` | | The sent `Message`. Sends it now. `409 busy` when it is being sent right now. |

### Rules and words

Both look at each new message of somebody else, also while no window is open. What they decide about the notification is in `alert` of the `message.upserted` event that brings the message: `{notify: "always" | "never", word?}`. A word goes above a rule.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/rules` | | List of `ChatRule` in the order in which they work: `{id, name, enabled, when, then, stop?}`. `when` is `{from?, chat?, text?, networks?, kinds?, has_files?}`: all that is filled in has to match, of a list one is enough. `kinds` are `dm`, `group` and `channel`. `then` is `{label?, archive?, mute?, low_priority?, read?, notify?}`, with the id of a label. `stop` leaves out the rules after it. |
| `POST /v1/rules` | A `ChatRule`. | The `ChatRule`. Without `id` it is added at the end, at most 100. |
| `DELETE /v1/rules/{id}` | | `204`. What the rule did stays. |
| `POST /v1/rules/order` | `{ids}` | `204`. |
| `POST /v1/rules/try` | A `ChatRule`. | `{checked, hits, chats, messages}`: which of the last 3,000 messages it would have hit. Changes nothing. |
| `GET /v1/rules/log` | | The last 200 changes to chats: `{n, at, rule_id, rule_name, chat_id, chat_title, did, undone}`. |
| `POST /v1/rules/log/{n}/undo` | | The `Chat`. That rule leaves the chat alone until the rule itself changes. |
| `GET /v1/alert-words` | | `{words}`. |
| `PUT /v1/alert-words` | `{words}` | `{words}` as they were kept, at most 100. They match as whole words. |

### Notifications for browsers

For [Atrium in the browser](web.md). A device is a push subscription of a browser; messages to it are sealed (RFC 8291) and signed (RFC 8292).

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/push` | | `{key}`: the `applicationServerKey` to subscribe with. |
| `PUT /v1/push/devices` | `{endpoint, keys: {p256dh, auth}, session, preview, lang, mail, reads, events, before, zone}` | `204`. With `mail` it also hears of new mail. With `events` it hears of what begins in the calendars, `before` minutes ahead (at most 120, -1 is never), with the time in `zone`. With `reads` its page knows that a message with `read` takes the notification of a chat, or with `mail` of mail, away. `lang` is the language of what Atrium itself writes, such as "New message": `en`, `nl`, `de`, `fr` or `es`. `session` is the id of the signed-in browser: when that is signed out, the notifications stop. Only addresses of the push services of Google, Apple, Mozilla and Microsoft are taken. |
| `POST /v1/push/devices/find` | `{endpoint}` | `{on, preview, lang, reads, mail, has_mail, events, before, zone, has_events}`. `has_mail` is false for an Atrium without mail, such as one in the cloud, and `has_events` for one without calendars. |
| `POST /v1/push/devices/remove` | `{endpoint}` | `204`. |
| `POST /v1/push/shown` | `{endpoint, ids}` | `204`. The page of this browser showed these messages, mails, calls or events (`event:` with the id) itself, because somebody was busy in it. It gets no push message about them when this comes within the few seconds that Atrium waits before it sends one. |
| `POST /v1/push/test` | `{endpoint}` | `204`, after one notification was sent. |

### What the computer does for a browser

Only for [Atrium in the browser](web.md).

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/web` | | `{window, has_mail, has_calendar, calendars, mail, mail_ask?}`: whether this Atrium has an app window that can help, can have mail and calendars, has calendars connected, and lets browsers use its mail. `mail_ask` is how it goes with asking for that: `none`, `waiting` or `denied`. |
| `POST /v1/web/mail/ask` | | `{mail_ask}`. Asks the person on this computer whether browsers may use its mail. It changes nothing by itself: the answer is `web_mail` or `web_mail_deny` in `PUT /v1/sync/options`, which a browser cannot use. `404` without mail and on an always-on Atrium. |
| `POST /v1/web/window/{call}` | what the call needs | What the window answered. `call` is `can`, `ai`, `transcribe`, `hear`, `gifs`, `gif-preview` or `gif`. `hear` takes `{language, audio}`, a WAV file in base64 of what was just said to hands-free; without `audio` the computer only loads its speech model. `404` on an always-on Atrium, which has no window. |

### Keys on an always-on Atrium

Only an [always-on Atrium](always-on.md) has these; elsewhere they answer `404`. An app that shows its chats passes them on.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/keys` | | `{giphy, ai, ai_url}`: which keys it has. The keys themselves never come back. |
| `PUT /v1/keys/{name}` | `{value?, url?}` | The same. `name` is `giphy` or `ai`. An empty `value` removes the key. `ai` needs the `url` of the service, `https` and on the internet; without a `value` only the path of that address can change. |
| `GET /v1/gifs?q=…&previews=later` | | `[{id, title, preview, width, height}]`, with `preview` as a data URL. Without `q` the popular ones. With `previews=later` it answers sooner: `preview` is empty and `from` says where it is. |
| `GET /v1/gif-preview?from=…` | | `{preview}`: one preview, as a data URL. `from` is what the search gave. |
| `GET /v1/gifs/{id}?video=true` | | `{data}`: the GIF, in base64. With `video` it is an MP4, when GIPHY has one. |
| `POST /v1/ai/chat` | `{model, messages: [{role, content}]}` | `{text}` |
| `POST /v1/ai/transcribe` | `{model, media_id}` | `{text}` |
| `POST /v1/ai/hear` | `{model, language, audio, names?}`: a wav file in base64, at most 8 MB, and names that can be in it | `{text}` |

### Storage

| Route | Answer |
| --- | --- |
| `GET /v1/keep` | `{vanishing}`: whether view-once and disappearing messages are kept, encrypted, after they are gone. `false` until somebody turns it on. |
| `PUT /v1/keep` | `{vanishing: bool}`. The new value, for messages from now on. |
| `GET /v1/typed` | `{on, stay_online}`: whether Atrium remembers who began to write and sent nothing, and whether accounts stay online for that while somebody uses their computer. Both `false` until somebody turns them on. |
| `PUT /v1/typed` | `{on: bool, stay_online: bool}`. The new values. Turning `on` off removes what was remembered. |
| `GET /v1/storage` | `{media_bytes, unused_bytes}`. Unused files are not used by any message or person and are older than an hour. |
| `POST /v1/storage/clean` | `{freed_bytes}`. Removes the unused files. |

### Calendar

Calendars of the person: Calendar by Infaris, Google, iCloud, Microsoft, CalDAV and iCal addresses. They are read from a database of Atrium, so these routes answer at once; the servers are asked in the background. While the app shows the chats of an always-on Atrium that has calendars, or when this computer has none, these routes are about the calendars there. An account that is still on this computer is always reached here by its id. The shapes are in `core/internal/calendar/model.go`.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/calendar` | | `{accounts, calendars, from, to, server?, zone?, series, logos}`. `logos` is a list of `{account_id, group?, logo, logo_dark?}`: the logos of the accounts, found on the site of their mail domain or chosen by the person, as small square PNGs in a data address, without `group` for the calendars of the account itself. An older core leaves `logos` out and cannot keep any. `series` is true when `rule` and `?series=1` for changing an event work; an older core leaves it out and would ignore them. `server` is true for calendars on an always-on Atrium, which counts days in `zone`. `from` and `to` are the time of which events are kept here: 3 months back to about a year ahead. The `state` of an account is `connecting`, `connected`, `offline` or `needs_sign_in`. |
| `GET /v1/calendar/events` | | Query `from` and `to`, at most 800 days. Every event in that time, also of calendars that are not `visible`. Each time of an event that repeats is an event of its own. Whole days have `day` and `last_day` ("2026-12-28", both included). What the calendar says is there too, and left out when it says nothing: `people` (`{name?, email?, answer?, organizer?, optional?, room?}`, at most 50, while `guests` is how many there are), `answer` of the person (`yes`, `maybe` or `no`), `answers_hidden` when the calendar does not tell what everybody answered, `alerts` in minutes before, `rule`, `tentative`, `free`, `private`, `tags`, `page`, `task`, `also_in`, `created` and `changed`. |
| `GET /v1/calendar/events/{id}` | | One event, or one time of an event that repeats. |
| `GET /v1/calendar/search` | | Query `q`, `limit` (default 30, at most 100), `from` and `to`. Events with every word of `q` in their title, place, notes, link or the name of their calendar, also of calendars that are not `visible`. Words in double quotes belong together. Those with the words in the title come first, then what comes next, then what is over. An event that repeats is there once, with its next time. |
| `POST /v1/calendar/refresh` | `{zone?}` | `204` at once. `zone`, such as `Europe/Amsterdam`, tells an always-on Atrium where the person is. Looks at every account that was not looked at in the last 15 seconds. |
| `PATCH /v1/calendar/calendars/{id}` | `{visible?, logo?}` | the calendar. Only for Atrium: nothing changes at the provider. `logo` is a PNG, JPEG or GIF of at most 5 MB in base64, or empty to take it away, and then none is looked for either. It is for every calendar with the same `account_id` and `group`, see `logos` in `GET /v1/calendar`. |
| `POST /v1/calendar/events` | `{calendar_id, title, start, end, day?, last_day?, place?, notes?, link?, repeat?, rule?, zone, key}` | `204`, when it is in the calendar at the provider and here. `repeat` is `day`, `week`, `month` or `year`. `rule` says more: `{every, interval?, days?, nth?, month_day?, until?, count?}`, with `days` as `MO` for a week, or one of them with `nth` (1 to 5, or -1 for the last) for a month, `month_day` -1 for its last day, and `until` ("2027-06-30", included) or `count`. The event has to be on a day of its rule. The same `key` makes it once. |
| `PUT /v1/calendar/events/{id}` | the same, without `key` | `204`. Of an event that repeats only this time, and then `repeat` and `rule` do nothing. With `?series=1` every time: only what is different from this one time changes, another day moves all of them as many days, without `rule` the rule stays or moves along, and `repeat` `never` leaves only this time. An event with a `rule` and `?series=1` starts to repeat. With another `calendar_id` it moves to that calendar and gets another id; without one it stays. An event with guests, or a whole series, only moves inside one account of Calendar by Infaris, `400` otherwise. `409 conflict` when somebody changed it in the meantime. |
| `DELETE /v1/calendar/events/{id}` | | `204`. Of an event that repeats only this time, or with `?series=1` all of them. |
| `POST /v1/calendar/accounts` | `{provider, email?, username?, password?, url?, name?}` | the account, after signing in worked. `provider` is `google` or `icloud` (`email` and an app password), `caldav` (`url`, `username`, `password`) or `feed` (`url`). |
| `PATCH /v1/calendar/accounts/{id}` | `{name?, password?}` | the account |
| `PUT /v1/calendar/accounts/{id}` | an account with its sign-in and calendars, see `Moved` in `core/internal/calendar/server.go` | the account. Only on an always-on Atrium: a computer gives an account away with it. Sending it again is harmless. `409 there` when the same account is there already. |
| `GET /v1/calendar/place` | | `{there, name?, here}`: whether the calendars of the followed Atrium show, the name of the one that can take calendars, and the accounts on this computer. |
| `POST /v1/calendar/move` | `{zone?}` | `{moved, left: [{id, name, error}]}`. Gives every account of this computer to the always-on Atrium that the app shows. What could not move stays here, with the reason. |
| `DELETE /v1/calendar/accounts/{id}` | | `204`. Forgets the sign-in and the copy here. |
| `POST /v1/calendar/accounts/{id}/reconnect` | | the account. Tries again now. |
| `GET /v1/calendar/accounts/{id}/mailboxes` | | `[{email, name?}]`: the mailboxes in Calendar by Infaris, without passwords. Empty for other accounts. |
| `POST /v1/calendar/sign-ins` | `{provider}` or `{account_id}` | `{id, url, state}`. For `infaris` and `microsoft`. Open `url` in the browser of the person; the core waits ten minutes for the answer on a port of this computer. |
| `GET /v1/calendar/sign-ins/{id}` | | `{id, state, error?, account?}`; `state` is `waiting`, `done` or `failed`. |
| `DELETE /v1/calendar/sign-ins/{id}` | | `204`. Stops waiting. |

### Status updates

| Route | Answer |
| --- | --- |
| `POST /v1/statuses/refresh` | `204`, when it is known who posted which Instagram stories. A `message.upserted` event tells about each of them meanwhile, the newest people first. Their files are not fetched. Does nothing when it was asked less than ten minutes ago. WhatsApp sends its status updates by itself. |
| `GET /v1/statuses/seen` | `{seen: {sender_id: timestamp}}`: the newest update of each person that was looked at, in Atrium or in the app of the network. |
| `POST /v1/statuses/seen` | Body `{seen}`, the same. `204`. A time only goes forward. The networks hear about the updates that were new until then, so who posted them can see it, unless the settings keep that private (`storyViews`). |

### Account and sync

The optional account of [sync.md](sync.md). The core talks to the sync server, and passwords only travel over this connection: they are never stored. A `SyncStatus` is `{signed_in, state, error?, server?, user?, method?, device_id?, device_name?, last_sync?, pending, waiting, networks, connect_here, ...}`; all fields are in `types.ts`.

With two-step verification on, signing in without a `code` answers `403 sync_second_step`, and with a wrong one `403 sync_wrong_step_code`. Send the same request again with the `code`: six digits of the app, or a backup code.

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /v1/sync/status` | | The `SyncStatus`. |
| `POST /v1/sync/now` | | The `SyncStatus`, after a round. When that did not work it says why. |
| `POST /v1/sync/warning/accept` | | The `SyncStatus`, without the `warning` about the server. |
| `GET /v1/sync/method` | query `server` | `{method: "password" \| "infaris", server, invite, open, passwords}`: how that server signs people in. |
| `POST /v1/sync/email/start` | `{server, email}` | `{email, code_length, expires_in}`. Sends a code by mail (method `infaris`). |
| `POST /v1/sync/email/verify` | `{code}` | `{exists}`: whether there is an account for that address. |
| `POST /v1/sync/email/create` | `{invite?, device_name?}` | `{recovery_key}`. Makes the account. |
| `POST /v1/sync/email/unlock` | `{recovery_key, device_name?, code?}` | The `SyncStatus`. Opens the account that is there. |
| `POST /v1/sync/signup` | `{server, user, password, invite?, device_name?}` | `{recovery_key}` |
| `POST /v1/sync/signin` | `{server, user, password, device_name?, code?}` | The `SyncStatus`. |
| `POST /v1/sync/relogin` | `{password, code?}` | The `SyncStatus`, after the server ended the sign-in of this computer. |
| `POST /v1/sync/signout` | `{remove_local?}` | The `SyncStatus`. With `remove_local` the networks and mailboxes go from this computer too. |
| `POST /v1/sync/recover` | `{server, user, recovery_key, password, device_name?, code?}` | `{recovery_key}`: a new one. `password` is the new password. |
| `POST /v1/sync/start-over/request` | `{server, user}` | `{wait_ms}`: how long before the encrypted data on the server can go. |
| `POST /v1/sync/start-over/confirm` | `{server, user}` | `204` |
| `POST /v1/sync/password` | `{old_password?, new_password, revoke_others?, rotate?}` | `{recovery_key}`, empty without `rotate`, which replaces the key of the data. |
| `POST /v1/sync/recovery-key` | `{password}` | `{recovery_key}` |
| `POST /v1/sync/recovery-key/confirm` | | `204`. The person kept it. |
| `DELETE /v1/sync/account` | | `204`. Deletes the account and its data on the server. |
| `GET /v1/sync/devices` | | List of `{id, name, os?, created, last_seen, current}`. |
| `DELETE /v1/sync/devices/{id}` | | `204`. Signs that computer out. |
| `POST /v1/sync/devices/{id}/revoke` | `{password}` | `{recovery_key}`. The same, and replaces the key of the data. |
| `GET /v1/sync/passkeys` | | List of `{id, label, created, used}`: the passkeys that open the account in a browser. |
| `DELETE /v1/sync/passkeys/{id}` | | `204`. That passkey no longer works. |
| `GET /v1/sync/two-step` | | `{available, on, backup_left}`: whether signing in with a password or a recovery key also takes a code. `available` is false when the server is too old for it. |
| `POST /v1/sync/two-step/secret` | | `{secret, uri}`: a new secret for an authenticator app, and the same for a QR code. Nothing is turned on yet. |
| `POST /v1/sync/two-step` | `{secret, code}` | `{codes}`. Turns it on, with a code of the app as proof that it has the secret. The backup codes are given only here. |
| `POST /v1/sync/two-step/codes` | | `{codes}`. New backup codes. The old ones stop working. |
| `DELETE /v1/sync/two-step` | | `204`. Turns it off. |
| `POST /v1/sync/rekey` | `{password}` | `{recovery_key}`. Replaces the key of the data. |
| `POST /v1/sync/pair` | `{server, user, label}` | `204`. Asks another computer of the account to let this one in. |
| `GET /v1/sync/pair` | | `{state: "waiting" \| "compare" \| "confirm" \| "denied", code?}` |
| `POST /v1/sync/pair/confirm` | `{yes}` | `204`. Whether the answer came from the other computer of the person. |
| `GET /v1/sync/approvals` | query `take` | The computers that ask to come in: `{id, label, ready, elsewhere?}`. `take` is the `id` that this screen deals with. |
| `POST /v1/sync/approvals/{id}/approve` | `{code}` | `204`. The code that the new computer shows. |
| `DELETE /v1/sync/approvals/{id}` | | `204`. Refuses it. |
| `GET /v1/sync/settings` | | The settings of the app, by name. |
| `PUT /v1/sync/settings` | `{changes, from?}` | `204`. `changes` has the settings that change, and `null` removes one. |
| `GET /v1/sync/backgrounds` | | The ids of the pictures of the person for behind the chats, the oldest first. `chatBackground` in the settings is the one that is on. |
| `GET /v1/sync/backgrounds/{id}` | | `{data}`: the picture in base64. `404` when it is not there. |
| `PUT /v1/sync/backgrounds/{id}` | `{data}` | `204`. A WebP or JPEG of at most 180 KB and 2560 pixels, in base64. The app makes up the `id`: `photo-` and 6 to 20 small letters and digits. A picture never changes: with an `id` that is there already nothing happens. |
| `DELETE /v1/sync/backgrounds/{id}` | | `204`. Removes it on the other devices too. |
| `PUT /v1/sync/options` | `{device_settings?, connect_skipped?, mail_passwords?, mail_signed_in?, web_access?, web_mail?, web_mail_deny?}` | The `SyncStatus`. Choices of this computer. `web_mail` needs `web_access`. `web_mail_deny` is a no to a browser that asked for mail (`web_mail_ask` in the status, the time until when it waits). |
| `GET /v1/sync/chat-keys` | | `{<chat id>: <key>}`: the names of chats that are the same on every computer. |
| `GET /v1/sync/cloud` | | `{available, state: "off" \| "on" \| "locked" \| "stopped" \| "deleting", device_id?, paused?, full?}`: Atrium in the [cloud](cloud.md). |
| `PUT /v1/sync/cloud` | `{on}` or `{locked}` | The same. Off removes the chats there. |
| `GET /v1/sync/sources` | | The other computers of the account whose chats can be shown here: `{id, name, always_on?}`. |
| `PUT /v1/sync/source` | `{id, here?}` | The `SyncStatus`. Shows the chats of that one, an empty `id` those of this computer. With `here` the app also shows the networks that are only connected on this computer: it asks for those with `?here=1` on the same routes, also on `/v1/stream`, and puts both in one list. |
| `GET /v1/sync/move` | | `{state: "" \| "sending" \| "finishing" \| "waiting", networks, to?, copied, sent, total, placed?, error?, moved, files}`: how moving accounts to an always-on Atrium goes. |
| `GET /v1/sync/move/choices` | query `to` | `[{network, accounts, reason?}]`. `reason` is `elsewhere` or `taken` when it cannot move. |
| `POST /v1/sync/move` | `{to, networks}` | The same as `GET`. `to` is the `id` of a source that is always on. `409 move_refused` says why it does not start. |
| `DELETE /v1/sync/move` | | The same as `GET`. Stops it, as long as nothing is there yet. |

An always-on Atrium takes the accounts with the routes below. Only the core of another computer of the account uses them; elsewhere they answer `404`.

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/move` | | `{schema, networks, taken}`: what can come here. |
| `POST /v1/move` | `{id, schema, networks}` | `204`. Begins a move. The sender makes up the `id`, 32 hexadecimal digits. |
| `PUT /v1/move/{id}/parts/{n}` | The bytes of that part | `204` |
| `POST /v1/move/{id}/commit` | `{parts, sha256}` | `{state, error?, percent?}`. Ask again until it is `done` or `failed`. |
| `DELETE /v1/move/{id}` | | `204`. Forgets what was sent. |
| `POST /v1/move/files` | A list of media ids | The ones that are not here yet. |
| `PUT /v1/move/files/{id}` | The bytes of the file | `204` |

### Backup

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/backup` | `{password, media: bool}` | An encrypted copy of the messages, accounts and network sessions (and with `media` the photos and files) as a stream. The password has at least 10 characters. When it fails halfway the connection is cut. |
| `POST /v1/restore` | The file as the raw body, with the password in the header `X-Backup-Password` (base64 of the UTF-8 text) | `{made_at, version, media}`. Checks the whole file and keeps it ready; it replaces the data the next time the core starts. The replaced data goes to a `before-restore-<time>` folder in the data folder. |
| `DELETE /v1/restore` | | `204`. Forgets a backup that is ready. |

The file is a gzipped tar, sealed in pieces of 64 KiB with XChaCha20-Poly1305 and a key from Argon2id (`core/internal/backup`). A file that was changed or cut short is refused as a whole. The sync sign-in is not in it.

## Events

`GET /v1/stream` is a WebSocket (`ws://127.0.0.1:<port>/v1/stream?ticket=<ticket>`, see Access rules). Every change in the store arrives as one text frame:

```json
{"seq": 194, "type": "chat.updated", "data": { "...": "the chat" }}
```

`seq` goes up by one for every event. Every start of the core begins at a higher number than the one before (the time in microseconds), so do not expect it to start at 1. It stays below 2^53. After a connection drops, reconnect with `?since=<last seq you saw>` and the core replays what you missed, as long as it is still in its buffer (the last 4096 events).

The first frame is always `hello`:

```json
{"seq": 194, "type": "hello", "data": {"seq": 194, "resync": false}}
```

`seq` is the current position. When `resync` is `true` the core could not replay (your `since` is too old, or the core restarted): load everything again with the routes above. A client that falls too far behind is disconnected with close code 1013 and should reconnect. The core pings every 25 seconds.

| `type` | `data` |
| --- | --- |
| `hello` | `{seq, resync}` |
| `account.updated` | the `Account` (also on state changes) |
| `account.removed` | `{id}`. Its chats go with it, each as a `chat.removed` first. |
| `chat.updated` | the `Chat` |
| `chats.updated` | `{chats: [Chat]}`, up to 500 chats changed together (batch patch) |
| `chat.removed` | `{id}` |
| `history.updated` | the `HistoryImport` of WhatsApp, at most every two seconds while it runs. |
| `history.network` | the same for another network. |
| `message.upserted` | the `Message`. New, changed (edit, reaction, status, vote, deletion). Replace by `id` or `client_txn_id`. |
| `change.refused` | `{chat_id, message_id, action, reason}`: the network did not take an edit or a delete (`action` is `edit` or `delete`), so the others still see the message as it was. The old text of an edit came back with a `message.upserted` before it; a deleted message stays deleted here. |
| `reaction.added` | `{message, name, key, timestamp}`: somebody just reacted to a message of the user. A `message.upserted` with the reaction in it comes before it. |
| `typing` | `{chat_id, sender_name, typing, timeout_ms?}`. Without a repeat it ends after `timeout_ms`. |
| `receipt` | the `Receipt` |
| `coder.updated` | `{chat_id}`: ask again how the coding agent of that chat is doing. |
| `call.updated` | the `Call`, when it begins to ring and on every change until it has ended |
| `contact.updated` | the `Contact` |
| `contact.removed` | `{id}` (after a merge) |
| `suggestions.updated` | the full list of merge suggestions |
| `label.updated` | the `Label` |
| `rules.updated` | `{}`: the rules, their log or the words changed. |
| `typed.updated` | `{chat_id}`: ask again who began to write in that chat and sent nothing. An empty `chat_id` means every chat, and the settings. |
| `calendar.changed` | `{}`: accounts, calendars or events are different. Load them again. |
| `status.seen` | `{seen: {sender_id: timestamp}}`: until when the status updates of these people were looked at, only what changed. |
| `label.removed` | `{id}` |
| `reminder.updated` | the `Reminder` |
| `reminder.removed` | `{id}` |
| `reminder.fired` | the `Reminder`. Time to remind the user. |
| `scheduled.updated` | the `Scheduled` |
| `scheduled.removed` | `{id}` |
| `agent.trigger` | the `Trigger`, after every change |
| `handsfree.say` | `{id, kind, say, chat_id?, job_id?, at, ask?}`: something to say out loud. `kind` is `message`, `agent`, `reminder` or `failed` (a network refused what was sent). `ask` is `text` when it is a question: what is said next, with this `id` as `heard`, is the answer. |
| `handsfree.ask` | `{id, client, call, data}`: hands-free on an always-on Atrium has no AI key and asks the browser that talks, the `client` of the `turn`, to let a computer do it. `call` is `ai` with `{instruction, text}`, or `transcribe` with `{media_id}`. The answer goes to `POST /v1/handsfree/answers/{id}`. |
| `handsfree.job` | the work of an agent that was started by voice, on every change |
| `agent.request` | an agent request, on every change |
| `agent.app` | `{id, type, data, until}`: an agent asks something of the window. One client answers with `POST /v1/agent-app/{id}`, and does nothing after `until`. |
| `source.changed` | none: the chats come from another computer now, or from this one again (`PUT /v1/sync/source`). Load everything again. |
| `sync.status` | the `SyncStatus`, on every change |
| `sync.backgrounds` | `{}`: a picture for behind the chats was added or removed, here or on another device. Ask for the list. |
| `sync.settings` | `{changes}`: settings that came in from another computer; `null` is one that was removed. |
| `sync.settings.here` | `{changes, from}`: another screen on this core changed settings with `PUT /v1/sync/settings`. `from` is the name that screen gave itself there, so it can leave out its own. |
| `login.updated` | the `LoginStep` of a running login |

Events can arrive twice, or in a different order than the messages were written (backfill brings old messages). A client should treat `message.upserted` as "set this message", and order by `timestamp`. The app does exactly that in `app/src/renderer/src/store/reducers.ts`.

## Examples

Run against `atriumd --demo`. `$B` is `http://127.0.0.1:<port>` and `$TOKEN` the token from the ready line.

```sh
curl -H "Authorization: Bearer $TOKEN" $B/v1/health
# {"accounts":{"healthy":5,"total":6},"demo":true,"uptime_ms":7310,"version":"0.1.0-dev"}
```

Without a token, or from the wrong origin or host:

```sh
curl $B/v1/health
# 401 {"error":{"code":"unauthorized","message":"Missing or wrong token"}}
curl -H "Authorization: Bearer $TOKEN" -H "Origin: https://example.org" $B/v1/health
# 403 {"error":{"code":"forbidden_origin","message":"This origin may not use the Atrium API"}}
curl -H "Authorization: Bearer $TOKEN" -H "Host: example.org" $B/v1/health
# 403 {"error":{"code":"forbidden","message":"Unexpected Host header"}}
```

List the two newest chats, then the last messages of one:

```sh
curl -H "Authorization: Bearer $TOKEN" "$B/v1/chats?limit=2"
# {"chats":[{"id":"cdemo.0","network":"whatsapp","kind":"dm","title":"Sanne Verhoef","unread_count":2,...}, ...],"next_cursor":"2"}

curl -H "Authorization: Bearer $TOKEN" "$B/v1/messages?chat_ids=cdemo.0&limit=2"
# {"has_more":true,"messages":[{"id":"mdemo9", ... "text":"Can you bring the good coffee? ..."}, {"id":"mdemo10", ...}]}
```

Send a message, and what an empty one answers:

```sh
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"On my way","client_txn_id":"txn-1"}' $B/v1/chats/cdemo.0/messages
# {"id":"mdemo48","chat_id":"cdemo.0",...,"kind":"text","text":"On my way","status":"pending","client_txn_id":"txn-1"}

curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"   "}' $B/v1/chats/cdemo.0/messages
# 400 {"error":{"code":"bad_request","message":"The message is empty"}}
```

Mute a chat for ever and rename it for yourself, and an unknown field:

```sh
curl -X PATCH -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"muted_until":-1,"custom_title":"Sanne V."}' $B/v1/chats/cdemo.0
# the Chat, now with "muted_until":-1 and "title":"Sanne V."

curl -X PATCH -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"colour":1}' $B/v1/chats/cdemo.0
# 400 {"error":{"code":"bad_request","message":"Unknown field \"colour\""}}
```

A label with active hours, a reminder and a scheduled message:

```sh
curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Family","color":"#EC4899","icon":"heart","hours":{"days":[0,6],"from":"09:00","to":"21:00"}}' \
  $B/v1/labels/family
# {"id":"family","name":"Family",...,"hours":{"days":[0,6],"from":"09:00","to":"21:00"}}

curl -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"chat_id":"cdemo.0","note":"Ask about Friday","at":1797892580000,"if_no_reply":true}' $B/v1/reminders/r1

curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"Happy birthday!","send_at":1797896180000,"client_txn_id":"sch-1"}' $B/v1/chats/cdemo.0/scheduled
# {"id":"sch-1","chat_id":"cdemo.0","text":"Happy birthday!","send_at":1797896180000,"cancel_on_reply":false,...}
```

A location on a network without locations, and export as text:

```sh
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"lat":52.37,"lng":4.9}' $B/v1/chats/cdemo.2/location
# {"id":"...","kind":"text","text":"https://www.openstreetmap.org/?mlat=52.370000&mlon=4.900000#map=16/52.370000/4.900000",...}

curl -H "Authorization: Bearer $TOKEN" "$B/v1/chats/cdemo.0/export?format=txt"
# Sanne V. (whatsapp)
#
# [2026-12-19 19:34] Sanne Verhoef: Are we still on for the lake house weekend?
# ...
```

Follow the event stream from Node.js 22 or later (a global `WebSocket`) and go on after the last event you saw:

```js
const { ticket } = await (
  await fetch(`http://127.0.0.1:${port}/v1/stream/ticket`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
).json()
let last = 0 // keep this for the next connection
const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/stream?ticket=${ticket}&since=${last}`)
ws.onmessage = (m) => {
  const event = JSON.parse(m.data)
  last = event.seq
  console.log(event.type)
}
// hello, then what you missed, then live events
```
