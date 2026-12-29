# Performance

Atrium has to stay instant on a heavy account: 5,000 chats, 500,000 messages, 10,000 contacts and
10 networks. This page says how to measure that, what the budgets are and what was found.

## Measuring

```sh
# once: a synthetic heavy account (about 35 s, 110 MB database, 50 MB media)
cd core && go run ./cmd/atrium-seed -dir /path/to/heavy -size heavy

# core: store benchmarks on that account (copied first, the original stays clean)
ATRIUM_BENCH_DB=/path/to/heavy go test ./internal/store -run xxx -bench . -benchtime 20x
ATRIUM_BENCH_DB=/path/to/heavy go test ./internal/store -run xxx -bench 'Burst|Backfill' -benchtime 1x
MAIL_FIND=50000 go test ./internal/mail -run '^TestWebArchiveSpeed$' -count=1 -v

# app: window, chat, typing, scrolling, memory, with budgets (exit code 1 when over)
cd app && npm run build
ATRIUM_CORE=/path/to/atriumd node scripts/perf.mjs /path/to/heavy

# app: search in the command bar, from input to visible message results
ATRIUM_CORE=/path/to/atriumd node scripts/search-perf.mjs /path/to/heavy

# app: start to chat list. Omit ATRIUM_BASE_CORE to compare two apps with the same core.
ATRIUM_CORE=/path/to/atriumd ATRIUM_BASE_CORE=/path/to/previous/atriumd \
  node scripts/startup.mjs /path/to/heavy out out-base

# browser: from opening it on a slow phone to the chat list, with sample chats
cd app && npm run build:web
ATRIUM_BIN=/path/to/folder/with/both node scripts/web-startup.mjs out-web out-web-base

# browser: the same search test as on desktop, with no extra CPU or round-trip delay
ATRIUM_BIN=/path/to/folder/with/both WEB_SEARCH=/path/to/heavy WEB_CPU=1 WEB_RTT=0 \
  node scripts/web-startup.mjs out-web
```

The two command bar checks enter the same five queries six times each. For each query they
wait for the actual matching messages and then one more frame. `PERF_JSON=1` prints all the
times as well as the table. Use a matching app and core for each run.

Without `ATRIUM_BENCH_DB` the benchmarks generate a small account. `perf.mjs` starts the app with
Chromium's window-occlusion throttling switched off: Chromium hides a window that other windows
cover and a hidden page gets no frames at all, which looks like a multi-second stall that no
profile can explain. Frame gaps while the page is hidden are not Atrium's.

## Budgets

| Check | Budget |
| --- | --- |
| Core API ready | 300 ms |
| Window with cached chats, cold | 1.2 s |
| Open a chat to painted | 80 ms |
| Keystroke to painted frame | 16 ms |
| Search in the core | 50 ms (one letter: 150 ms) |
| Scrolling | 55 fps or more |
| Renderer JS heap | 200 MB |

## What changed in the core

- Indexes through the normal migrations: chat order, snoozed chats, contacts by name and the small
  tables. The two big ones (`messages(ts)` and the client transaction id) are built in the
  background after start, with `IF NOT EXISTS`, so an update never blocks startup; search falls
  back to the old plan until the index exists.
- Chat list: keyset paging (`k:<pinned>:<activity>:<id>` cursors, numeric offsets still work) over
  the narrow `chats` rows first, joins only for the page.
- Search: two phases. The first selects only row ids, either from the full-text hits (few hits)
  or by walking the newest messages (many hits or filters only); the second loads wide rows for
  the final page. Results are identical to the old query, apart from a fixed order for messages
  with the same timestamp (`ts DESC, rowid DESC`).
- Writes: a message and its chat update are one transaction, account heartbeats are throttled to
  once a second, repeated chat updates are coalesced by the event hub (100 ms window, the latest
  data wins) and known chats are remembered instead of looked up again.
- Connections: one writer, four readers with their own page cache and memory-mapped reads;
  reasons per pragma are in `store.go`.
- Event hub: fixed ring without copying, a subscriber may lag 2,048 events (a 1,000-message
  burst fits), replay and coalescing are tested.
- Networks start in parallel.

## Numbers

Machine: AMD Ryzen 7 7435HS, 16 threads, Windows 11. Data: 5,000 chats, 500,000 messages,
10,000 contacts, 10 networks. Benchmarks in the store, per call.

| Operation | Before | After |
| --- | --- | --- |
| Chat list, first 200 | 89 ms | 3.0 ms |
| Chat list, all pages | 2.43 s | 58 ms |
| Unread tab | 21 ms | 3.3 ms |
| Open a busy chat | 1.2 ms | 0.7 ms |
| Page older messages | 1.4 ms | 0.6 ms |
| Search, common word | 102 ms | 10 ms |
| Search, two words | 111 ms | 33 ms |
| Search, prefix `co` | 404 ms | 10 ms |
| Search, one letter | 2.48 s | 88 ms |
| Search `from:` filter only | 6.15 s | 7 ms |
| Search `has:photo` | 5.56 s | 1.6 ms |
| Search with dates | 55 ms | 7 ms |
| Contact suggestions | 82 ms | 22 ms |
| Insert one incoming message | 11.8 ms | 0.9 ms |
| Burst of 1,000 incoming messages | 3.36 s | 0.98 s |
| Backfill of 50,000 messages | 258 s | 49 s |
| Store cold start | 153 ms | 18 ms |

In the app (same data, `perf.mjs`): core ready about 210 ms, first chat list 0.5 s cold, opening a
chat 28 ms, a keystroke 8 ms, thread scrolling 94 fps.

## Round 2

- **Inbox scrolling** on 5,000 chats with the fixed-height rows: 91 to 126 fps with and without
  reduced motion (120 and 300 px per frame), worst frame 38 ms. The 1 ms transitions were the cause.
- **Media**: `GET /v1/media/{id}?w=N` sends a cached thumbnail (64, 128, 256, 512, 768 or 1024 px
  wide, JPEG and PNG only, never larger than the original, photos with an EXIF rotation, sources over
  24 megapixels and anything else fall back to the original). Two to four are made at a time, by the
  number of processors, the cache holds 512 MB and removes the oldest. `ETag` and range requests work. The avatar, the files
  panel and the contact panel ask for thumbnails through `client.mediaUrl(url, width)`.
- **Backfill** is written in batches of up to the bridge's batch (one transaction, events for the
  newest 200 messages and one per chat): 50,000 messages in 10.9 s, readers stay at about 1 ms.
  A crash keeps either a whole batch or none of it.
- **Stream**: the app applies events once per frame (a timer covers a hidden window) and merges
  chat updates, so 500 messages in 10 s on an account with 2,000 chats loaded: worst frame 23 to
  30 ms, no long task. The demo core can run the same flood: `ATRIUM_DEMO_BURST=500:10:6` (count,
  seconds, delay) and, for a big account, `ATRIUM_DEMO_COPY=<seeded folder>`. Both exist only in
  the demo core.
- **Covered or minimized window** (Windows): Chromium's occlusion calculation left a restored window
  hidden for more than 24 s (no frames, old picture). It is switched off in `src/main/index.ts`;
  the same restore now shows frames within a second. The multi-second stalls after start-up had the
  same cause: 20 cold starts with the product build, worst frame 403 ms. While hidden the
  store keeps receiving and applying events and notifications are decided per event, not per frame.
- **Query plans**: `plans_test.go` records the statements of twelve common reads and fails on a
  full scan of a big table. It found one: loading the identities of a page of contacts.
  `migrate_test.go` upgrades a database from every earlier version and opens it twice.
- **Memory** (`perf.mjs`): app 424 MB, core 91 MB at rest; after opening 300 chats in a row 381
  MB and 91 MB, JS heap 8 to 9 MB, 1,055 DOM nodes: no growth.
- **Archive all read** is one request, `PATCH /v1/chats` (see api.md).

## Round 3

Measured on the account above with production builds, before and after, on one machine and with the
same script (60 Hz screen, so a frame is 16.7 ms).

| What | Before | After |
| --- | --- | --- |
| 500 messages in 10 s: worst frame | 184 ms | 17 ms |
| Open a chat to painted (median) | 73 ms | 38 ms |
| Keystroke in the composer, script time | 5.6 ms | 1.3 ms |
| Open the command bar | 42 ms | 29 ms |

- **Notification sound**: the first one made an `AudioContext`, which waits for the audio device
  and froze the window for 200 to 300 ms. It is now a small WAV played by an audio element, at most
  one every 250 ms.
- **Conversations** are built once and reused until one of their chats, their contact, or a mute or
  snooze that ends changes (`lib/merge.ts`). One message rebuilds one conversation, and only its row
  renders. The open chat, the badge and the inbox each follow only what they show.
- **Opening a chat** starts loading its messages when the mouse button goes down. A page of messages
  is merged in one pass and messages that did not change keep their object.
- **Composer** grows with `field-sizing` instead of measuring its height on every key.
- **Networks start behind the API**: the core is ready once its database is open. A request that
  needs a network waits for that network. The app shows the first 100 chats and loads the rest, the
  networks and the suggestions after that. On a warm machine this hardly changes the start (518 to
  492 ms, within the noise); it matters when a network is slow to start.
- `perf.mjs` measured opening a chat against the chat that was already open; it now waits for the
  new one, so its number is higher than in the older tables.

## Round 4

Same account, before and after in turns on one machine. Other programs kept that machine busy, so
compare the columns with each other and not with the tables above.

| What (median) | Before | After |
| --- | --- | --- |
| Start to chat list on screen (`startup.mjs`, 7 starts, both with the new core) | 1416 ms | 1155 ms |
| `/v1/search`, a common word | 110 ms | 31 ms |
| `/v1/search`, a word with `from:` | 111 ms | 30 ms |
| `/v1/search`, one letter | 202 ms | 182 ms |
| First script of the window | 919 kB | 669 kB |
| Script of the main process at start | 812 kB | 272 kB |

- **Search** asks for chats, messages and contacts at the same time, each on its own read
  connection. Contacts match their names and handles in one pass instead of one per contact.
- **Start**: the core and the window start side by side; the tray, updates, shortcut and login item
  follow. Settings, the status page, numbers, the viewer, the command bar and the dialogs are
  scripts of their own (`lib/later.ts`), loaded while the window is idle after the first list. The
  update library loads when it is first needed. The app no longer opens two sessions at start.
- Tried and dropped, because nothing measurable came of it: lighter inbox rows and CSS `contain`
  (scrolling already follows the screen), and a profile-guided build of the core.

## Round 5

Memory at rest, on an account with 500,000 messages. Private memory of the core after the same
requests, on a busy computer:

| When | Before | After |
| --- | --- | --- |
| Right after the requests | 193 MB | 181 MB |
| A minute later | 193 MB | 108 MB |

- **Databases** (`internal/dbidle`): SQLite keeps every page it read. Every 30 seconds one timer looks
  at all databases together and gives the pages back when hardly any were asked for. A scan of the
  whole database right after that took as long as before, because the system still has the file.
- 32 MB of what Windows calls private is a buffer of Go's crypto that is never touched. Every Go
  program has it, also `atrium-agent`, and it takes no memory.
- **Window**: the clock behind "5 min ago" stands still while the window is hidden, and a list in
  which nothing changed stays the same object, so it is not drawn again.

## Round 6: the core

Same account, with all indexes built, on an Intel Core i5-10300H with Windows 11. Old and new ran in
turns, four times; the numbers are the fastest of each, because other programs kept the machine busy.

| Operation | Before | After |
| --- | --- | --- |
| Get one chat | 0.14 ms | 0.03 ms |
| Mark a chat as read | 0.18 ms | 0.04 ms |
| Insert one incoming message | 0.92 ms | 0.42 ms |
| Burst of 1,000 incoming messages | 1.45 s | 0.85 s |
| Open a busy chat | 0.89 ms | 0.60 ms |
| Chat list, first 200 | 3.1 ms | 2.2 ms |
| Search, common word | 13.4 ms | 11.0 ms |
| Search, one letter | 120 ms | 101 ms |

- **Statements are kept** per connection (`internal/sqlitedb`), for the chats and for mail. SQLite
  parsed and planned the same statements again for every call, which was two thirds of the time of a
  small read.
- **Search right after an update** could fail with "database schema has changed", because the slow
  indexes are built while the app is in use. Such a statement is now sent again.
- **Search** collects its hits once and gets them as one list. The results are the same.

## Round 7: Atrium in the browser

A browser, the sync server and the core on one computer, with simulated lines in between: 40 ms and
30/10 Mbit for the browser, 30 ms and 100/20 Mbit for the computer. Headless Chrome, medians, from the
address to the chat list (the mark `atrium:list`). Other work ran on the same machine, so single
loads differ a lot.

| What | Before | After |
| --- | --- | --- |
| First load, 5,000 chats | 1.72 s | 0.66 s |
| Load again, 5,000 chats | 1.67 s | 0.58 s |
| First load, sample chats | 1.65 s | 0.82 s |
| Load again, sample chats | 1.23 s | 0.70 s |
| Received at a first load, sample chats | 1,255 KB | 414 KB |
| Open a chat, 5,000 chats | 0.49 s | 0.28 s |
| Send a message, nothing else going on | 0.47 s | 0.49 s |
| Send a message while 60 photos load | 1.04 s | 0.60 s |

Sending has 300 ms in it that the demo core always waits.

- The build makes a brotli and a gzip copy of every script and style; the server sends those.
- Connecting starts in a script of 16 KB next to the app instead of after it. It takes no ticket
  first, and the computer has a connection ready. That saves three waits for the line.
- Nothing in front of the list waits for `/v1/health` any more.
- Photos have eight places of their own and a window of 384 KB instead of 1 MB. What is on its way is
  in front of an answer, whatever its place. Many photos at once therefore take longer to come in.
- Where the browser can (`addRoutes`), the page and its files do not wait for the service worker.
- After five quiet seconds, coming back to the page checks the connection. Without an answer in
  0.4 s a new one is made next to it; that took up to 8 s.

### Opening a chat on a phone

WebKit as an iPhone 14, the sample chats, a line of 200 ms there and back, from the tap to the first
frame with messages, eight chats: 285 to 362 ms before, 39 to 105 ms after.

- The page fetches the messages of the 20 chats at the top of the list before one is opened, three at
  a time (`web/ahead.ts`). They stay in memory only.
- The list of messages scrolled to the end before it had measured its rows. On an iPhone that delays
  every correction until the scrolling is over, and sometimes the event it waits for never comes: the
  chat stayed empty with its messages loaded. It now measures first, and always draws the last rows.

## Round 8: opening Atrium on a phone

`scripts/web-startup.mjs`: headless Chrome with a processor four times as slow, 120 ms there and back
and 10 Mbit, sample chats, signed in with "Stay signed in", no connections left from before. Before
and after by turns, medians of 4 or 5 for each round. Not measured on a real phone.

| From opening the page | Before | After |
| --- | --- | --- |
| First picture | 0.45 to 0.56 s | 0.38 to 0.65 s |
| Chat list | 1.07 to 1.54 s | 0.49 to 0.89 s |
| Chat list, 400 ms there and back | 2.99 s | 0.65 s |

The rounds differ a lot. The chats from the computer itself did not get clearly faster: 0.90 to 1.16 s
before and 0.87 to 1.27 s after. With 400 ms there and back one round was slower (2.7 to 3.7 s) and a
shorter one faster (2.7 to 2.1 s).

- The service worker keeps the page and its files, so nothing on the screen waits for the network.
  Browsers with `addRoutes` read them without starting the worker.
- The list of last time is on by default with "Stay signed in", and an update no longer throws it away.
- A phone that has no network yet keeps the list and tries again, instead of loading the page anew.

## Round 9: no more flicker when Atrium opens in the browser

Before, the page was in the colours of the phone until the app had started, then showed the logo, an
empty shell and the list one after another. Now the first picture is the list, in the right theme.

Measured as in round 8, but with the two versions by turns in the same browser, 9 visits each, and
the list counted only once its rows can be seen. Medians. The computer was in use, and nothing was
measured on a real phone.

| From opening the page | Before | After |
| --- | --- | --- |
| First picture | 0.69 s, the logo | 0.47 s, the list |
| Chat list | 0.72 s | 0.52 s |
| Chats from the computer itself | 1.15 s | 1.29 s |

The last line got slower: drawing the list now goes before reading the app and before making the keys
of the connection. It happens behind a list that is already there.

- A script of its own in the head sets the theme and colours of last time before anything is drawn.
- The list as it was drawn last time is kept as text next to the copy, sealed in the same way. It is
  put on the page before the app is read, and the app draws the same list in its place at once.
- The connection opens at the same moment; only its keys wait for the first picture.
- The letters load early, so the text does not change its shape, and the line about connecting only
  comes after 2.5 s.
- After an update of the page, and without **Stay signed in**, the logo stays until there are chats.

## Round 10 — search and inbox updates

On Linux with an Intel Core Ultra 5 225U, using the same heavy seed for both builds, the median
time from entering a query in the desktop command bar to a frame with matching messages went
from **167 ms to 67 ms**. This includes the wait after typing. The test entered five different
queries six times each in one session per build. The first query took 211 ms before and 289 ms
after. In a separate check on the new build, the first query took 254 ms while the rest of the
inbox was loading and 83 ms when started after that work finished. The first run included a 103 ms
task on the renderer thread just after the last page came in. Startup timings vary with this overlap.

The store benchmarks below used the same database with background indexes already built.
Each number is the median of three runs of 25 calls. The old and new binaries took turns.

| Store operation | Before | After |
| --- | ---: | ---: |
| Search `meeting` | 9.16 ms | 1.88 ms |
| Search `co` | 7.40 ms | 2.49 ms |
| Search `a` | 71.79 ms | 20.82 ms |
| Search `meeting from:sanne` | 44.49 ms | 11.43 ms |
| Search `plan from:me` | 7.31 ms | 2.28 ms |
| Search `the plan` | 29.47 ms | 25.34 ms |
| Search `has:photo` | 1.49 ms | 0.92 ms |
| Search with no hits | 0.33 ms | 0.34 ms |
| Inbox, first 200 | 4.25 ms | 3.53 ms |
| Inbox, all pages of 200 | 47.85 ms | 44.68 ms |

- For plain text and `from:me`, the core tries the last matches added to the full-text index.
  The time index checks whether earlier rows could still outrank the page. If they could, for
  instance after importing history, the full search decides. A matching voice transcript also
  takes the full search path.
- With few text matches, the core checks sender names only for those matches. Searches for
  attachments and links can use the indexes already used by the shared files panel.
- The first screen still asks for 100 chats. The rest and reconnects use pages of up to 1,000,
  with the inbox and snoozed chats fetched in parallel. The screen and keyboard shortcuts share
  the sorted conversations until the data changes or a mute or snooze expires.
- A single message update scans the loaded messages once. A batch still builds lookup tables.
  Searches that move the timeline automatically keep the longer pause while typing.

Two isolated renderer checks in Node measured just the work in the store, excluding painting.
Getting the keyboard order for 5,000 chats with 4,200 different contacts went from 1.38 ms to
0.13 ms. Adding a live message to 1,000 loaded messages went from 23 to 10 microseconds. These
are medians of 11 batches of 30 and 500 calls, respectively.

## Round 11 — desktop startup

On the same Linux machine with the heavy seed, the median time from launching Electron to
the first frame with the chat list fell from **1,991 ms to 594 ms** (3.35× as fast). The
first page of chats arrived at 501 ms, down from 1,443 ms. The two builds took turns for
seven measured starts each after two warm-ups each. Both already had the search and inbox
changes from round 10. Each used its own core, Chromium profile and copy of the same seed.

This measures reopening Atrium with existing data. The core starts the real connectors with
no live sign-ins. Initial setup, downloading history and signing in to the web app are outside
this measurement.

- The inbox requests go first, ahead of suggestions and other background work.
- Local repairs take turns across networks so the inbox can still read the database. Network
  connections and file downloads continue in parallel. Stopping a network cancels its wait.
- To repair old messages the core looks through edits first and uses a small partial index
  for empty texts. The index builds in the background on upgrade.

## Round 12 — searching and updating a large inbox

The comparison used Linux on an Intel Core Ultra 5 225U and a copy of the same heavy seed for
each build. The previous version was `71885a65`. The two builds took turns on a shared machine.

### What appeared on screen

The command bar test used three fresh sessions per build, switching the order of the builds
in the middle round. It entered five queries six times each in every session. The desktop
ran in a 1440 × 900 virtual display without GPU acceleration. It started searching as soon
as the first inbox rows appeared. The browser test used a 390 × 844 phone viewport in
Chromium, a local sync server and a 10 Mbit/s connection with no added round-trip delay or
CPU slowdown. It let the inbox load for 3.5 seconds before searching. Compare builds within
each test, since the two clients start at different times.

| Median elapsed time | Before | After |
| --- | ---: | ---: |
| Desktop, input to matching messages (90 searches) | 82.7 ms | 39.2 ms |
| Browser, input to matching messages (90 searches) | 83.3 ms | 33.6 ms |
| Desktop, click to messages in the next chat (24 opens) | 112 ms | 76 ms |
| Desktop, confirm to unread badges cleared (3 runs of 400 chats) | 1,331 ms | 143 ms |
| Desktop, confirm to last read request completed | 1,283 ms | 449 ms |

The 95th percentile for search went from 119 to 96 ms on desktop and from 117 to 100 ms
in the browser. The desktop test closed the command bar after the searches, opened the
next eight chats and confirmed **Mark everything as read**. It waited for a new timeline
with messages and two animation frames for each open. The read check waited for the unread
badges to disappear and one more frame. Every run had 400 successful read requests and
the inbox still showed no unread chats after reloading.

A separate Node check used 5,000 chats belonging to 4,200 people, with five chats pinned.
It applied one `chat.updated` event at a time, then looked up the open conversation and
the inbox order. That took **5.49 ms before and 0.76 ms after** per update. Including the
visible inbox, status chats and unread badge took 7.90 ms before and 1.98 ms after. These
are just the store and selectors, excluding rendering. Each figure is the median of three
runs. Each run used nine batches of 20 updates after three warm-up batches.

### Core and store

With the indexes ready, each store benchmark ran four times per build, 60 calls per run
(`-benchtime=60x`). The order switched every round. These are medians of the four times per
call, without the window or the network.

| Store operation | Before | After |
| --- | ---: | ---: |
| `the plan` | 24.16 ms | 2.95 ms |
| `a` | 20.11 ms | 2.61 ms |
| `from:sanne` | 49.22 ms | 5.15 ms |
| `meeting` | 1.53 ms | 1.30 ms |
| `co` | 2.11 ms | 1.37 ms |
| `meeting from:sanne` | 10.03 ms | 9.77 ms |
| `plan from:me` | 1.88 ms | 1.74 ms |
| `meeting in:family` | 12.20 ms | 8.03 ms |
| No match | 0.18 ms | 0.22 ms |
| Chat titles and names, `san` | 8.36 ms | 3.45 ms |
| Suggested contact merges | 27.84 ms | 20.99 ms |
| First inbox page | 2.57 ms | 2.53 ms |
| Messages in a typical chat | 0.97 ms | 0.95 ms |

A word and a sender together still follow the text hits. Looking up completions adds a small
cost when there is no match. The largest gains were for a prefix with few completions and for
a frequent sender on their own.

- The core looks up the first word in the vocabulary of the existing full-text index. For a
  short list of simple completions it can read each word's newest matches first. Other prefixes
  keep the usual full-text search. The same check as in round 10 guards against older imports.
- A sender can fill a page from the latest 4,096 messages. If the page falls short, the full
  sender search decides. Searches inside selected chats only check senders there.
- The command bar already knows the people on each network and skips a second contact search.
  It starts the request in the input handler so that the core can search while the window
  updates local matches. It combines rapid edits and cancels superseded requests.
  Mail and calendar keep the short typing pause during a combined search. Asking for
  either one explicitly starts that search immediately after a pause.
  A search that jumps to the first match still waits for the reader to finish typing.
- A browser with a live connection can send the request in the same event. When both sides
  support it, a small JSON answer fits in one encrypted message with its headers. Large
  answers and older clients keep the streaming protocol.
- The inbox shares chat order and group membership across updates. A change to a contact or
  the arrival of a new chat rebuilds the groups. Marking all chats as read updates the list
  once and keeps each conversation's own receipt settings.

For web mail, `TestWebArchiveSpeed` filled 200 folders with 50,000 lines. Over two runs per
build, with ten searches per run, finding `offer` went from 117–121 ms to 14 ms. Filling the
folders took 1.60–1.76 s before and 1.56–1.59 s after. The date index lets a common query
stop when the page has enough distinct conversations. Empty folders skip lookups for lines
that cannot be there yet.

## Round 13: what the networks do by themselves

Machine: MacBook Pro, 14 cores, macOS. The heavy account with all indexes ready. Old and new ran in
turn, in an order that switched every round; these are medians of six rounds.

| Store operation | Before | After |
| --- | ---: | ---: |
| Name 500 chats again, nothing changed | 39.4 ms | 12.4 ms |
| The other side read 50 messages | 2.12 ms | 0.42 ms |
| A batch of 200 new messages | 8.4 ms | 6.8 ms |
| Mark a chat as read | 0.045 ms | 0.038 ms |
| One incoming message | 0.25 ms | 0.28 ms |
| A burst of 1,000 messages | 199 ms | 198 ms |

Writing 12,000 messages one by one, in the same way:

| Per run | Before | After |
| --- | ---: | ---: |
| Messages that took more than 5 ms | 33 | 4 |
| Time in those together | 246 ms | 49 ms |
| Slowest in a thousand (p99.9) | 7.0 ms | 4.5 ms |
| Slowest one | 28 ms | 28 ms |

So a burst is not faster on average, but it stalls far less often. One incoming message on its own
differs by less than the runs do among themselves.

- After a start a network names its chats again, nearly all as they were. `ResolveChat` and the
  other writes to a chat now skip one that is right already, with its event. A new name or photo of
  a person tells the direct chats with them, found with the index `chats_person`.
- Read receipts are one `UPDATE ... RETURNING` instead of one write for each message. Messages of a
  batch are read back together.
- The journal of SQLite goes to the database on a connection of its own (`sqlitedb.Checkpoint`),
  instead of in the commit that made it long enough. SQLite still does it itself when the journal
  gets four times as long. An encrypted database keeps the way of SQLite.

This round also made events more reliable. Each has a test in `hub_test.go` or `telling_test.go`:

- Event numbers go on after a restart, so a client can no longer miss what happened in between.
- An update that was waiting can no longer come after the event that removed the chat.
- A message that is stored is always told, also when something that belongs to it goes wrong.
- Reading the state and sending it are one step, so an older state cannot go out last.

The benchmarks are in `perf_quiet_bench_test.go`.

## Searching mail

Measured with `MAIL_FIND=100000 go test -run TestSearchSpeed -v ./internal/mail`, 100,000 mails in
one archive folder: a rare word 1 ms, a word that is in every mail 20 to 50 ms, with filters 6 to
55 ms. With many matches the list is walked from the newest mail down, because sorting all of them
took 250 ms.

The archive of web mailboxes has only the lines of their lists. `MAIL_FIND=50000 go test -run
TestWebArchiveSpeed -v ./internal/mail`, 50,000 mails in 200 folders: the name of one folder 1 ms, a
word that is in every mail 82 ms.

## Fetching mail

Run `MAIL_SPEED=2000 go test -run '^TestSpeed$' -v ./internal/mail` in `core` to time the first
500 messages, older mail and the median time from five deliveries to their notifications on a
local IMAP server. Small previews come in groups of up to 40, with a 2.5 MiB limit per request.
The worker checks for new mail and interactive work between groups. Refreshing a folder that was
synced in the last 30 seconds can now leave the IMAP connection in IDLE. The worker checks that
the folder is still fresh after any changes already queued for that mailbox.

## Web mailboxes

Run `ATRIUM_ONLY=ahead node scripts/mail-web.mjs` in `app` with the desktop app and core built
to measure opening six different messages in Sent Items. The local Outlook fixture takes two
seconds to start a new page and 300 ms to show a message. The test times the read request up
to the return of the body, checks the subject, text and HTML, and verifies that the two original
pages are back in their inboxes. It reports the first read separately from the median of the
next five. These timings exclude the renderer and the connection from a remote browser.

With the desktop app and core built, run `ATRIUM_ONLY=speed node scripts/mail-web.mjs` in `app`.
It checks the message IDs and order on every read and reports the median of five reads after
the first one. It covers Outlook with and without list data, a split inbox, a small inbox and
Gmail on the web. When the rows of an unsplit Outlook inbox match the total and the page has
finished loading, Atrium can stop without trying to scroll three more times.
During startup a list request can arrive before the window listens for it. Atrium repeats the
event with the same job ID so the window can pick it up once. This only applies to lists.

Measured with `ATRIUM_ONLY=ahead node scripts/mail-web.mjs`, in which a page that imitates Outlook
takes 2 s to answer. The real one differs with the connection and the mailbox.

| What | Asleep | Awake |
| --- | --- | --- |
| Open a mailbox | 2 s and more | 36 ms |
| Trash one mail from the list | 3.0 s | 0.3 s |
| List 30 sent messages | 2.9 s | 0.15 s |

For sent mail Atrium checks that Outlook selected Sent Items, changed its address to the standard
folder and replaced the inbox rows. This works for a manual refresh by folder name as well as a
list by role. The idle page has two seconds to show the requested rows. Atrium reads the recipients
from the page and checks that successive screens overlap. It falls back to the hidden page if the
list has a gap or stops early. The test covers a blank list, one that stops after four messages
and a refresh of the first 100 messages with older mail still in the archive. With the two-second
delay in this fixture, recovering from a blank list took 4.9 s, down from 10.1 s.

The hidden Outlook page can also switch from the inbox to Sent Items and stay there for the
next click. When a list, search or read finishes, background checks leave the page free for
two seconds. A check waits at most ten seconds for a gap between clicks. Reading an older
conversation still requires its exact key in the rows on screen. Run
`ATRIUM_ONLY=data,lists node scripts/mail-web.mjs` to check two older conversations after a
100-message list, a competing background job, and an empty folder opened by name. Atrium
accepts an empty folder early only when Outlook shows a stable zero total for that folder.
The unread count alone says nothing about the total.

With `ATRIUM_ONLY=pictures node scripts/mail-web.mjs`, a broken picture in an older message
used to hold up a logo in the open message for 12.1 s. Asking Outlook for just the inline
pictures referenced by the open message brought that down to 0.65 s in the same fixture.
Opening an older message can still load its own pictures. A broken picture in the open
message can still take up to 12 s.

- Atrium checks an open page every 1.5 s on screen and every 3 s out of sight. When the list
  changes it checks again after 400 ms. A page with more unread mail than before may draw for 5 s
  to put it in its list.
- New mail in the part of the inbox that is not open (Focused or Other) waited for the check, every 5
  minutes. Now it was in Atrium 8.2 s after the page counted it when Atrium could use the page itself,
  and after 12.8 s from the hidden page while somebody looked at the other part (`ATRIUM_ONLY=other`,
  one run each).
- With the screen off or locked, or on another workspace, the window counts as visible but draws nothing,
  and Outlook then shows an empty list. So a list only counts while the page draws. Otherwise the hidden
  page reads the inbox, and not again within 30 minutes while the page counts the same mail.
- The check for new mail opens the page a person would get and keeps it, while there is room.
- Two seconds after startup, pages start loading 400 ms apart. Atrium reads them one at a time.
- A page outside the window draws nothing, also with throttling off, and web mail fills its list only
  when it draws. While Atrium works in such a page it has one pixel in the corner of the window.
- Small changes happen in that page only with the buttons of the row. Opening the mail could tell its
  sender that it was read, so everything else still goes to the hidden page without pictures.
- A search opens no mail, so it uses that page too, when nobody has looked at it for a minute and it
  shows the top of the inbox. After that the page goes back to the inbox.
- Outlook ignores Enter in its search field for a second or so after it opens. Atrium presses it again
  until no folder is selected any more, and believes "nothing found" only after that. Waiting for the
  inbox first, as before, took 6 s when that was empty.
- The hidden page stays for three minutes after a job, so reading after a search starts at once.

## Known gaps

- Searches with several common prefixes can still spend most of their time reading the full-text
  index. A faster search in the store does not remove network latency in the browser.
- A thumbnail of an animated GIF or WebP is not made (the original is served).

## Renderer, second round
Each item has a measurement behind it.

1. (Done by the coordinator: transitions at 0s under reduced motion.)
2. Done in round 3: `known` in `features/CommandPalette.tsx` is made once per chat list.
3. Done in round 3: `counts` in `features/Inbox.tsx` is one loop and `focusKey` builds no array.
4. Done: failed avatar URLs are remembered for a minute (`components/Avatar.tsx`).
5. Done in this pass: `hooks/useConversations.ts` shares one `buildConversations` result among
   the Rail, Inbox, palette and conversation hooks instead of one per hook.
6. Done: the timeline asks for photos at the width it shows them (`thread-parts/Attachments.tsx`);
   only the viewer and downloads use the original.
