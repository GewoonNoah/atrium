# Account and sync

An Atrium account is optional. Without one, Atrium works fully on one computer.
With one, a second computer you sign in on looks the same: settings, labels,
merged contacts, your own chat names, pins, mutes, snoozes, archive, low
priority, reminders, scheduled messages, snippets, bookmarks, drafts, your
mailboxes and the list of networks you use.

Everything is encrypted on your computer before it is sent. The sync server
stores sealed blobs and cannot read a name, a setting or a message.

With an account you can also open your chats in a browser, through your own computer: see
[web.md](web.md). The app on your other computers can show those same accounts
and chats as well, while that computer is on. To have them when it is off, run an
[always-on Atrium](always-on.md).

## Which server

Atrium uses `https://atrium-sync.infaris.app` unless you name another one. Infaris runs
it, anyone can make an account on it, and you sign in with a code by email. To use your
own (see [Running the server](#running-the-server)), press **Change** below the sign-in
form in Settings, Account and sync. The encryption is the same either way: whoever runs
the server cannot read your data. Opening that page while signed out asks the server
which way of signing in it uses; nothing else is sent until you sign in.

## Two different accounts

- The **Atrium account** is only for sync. Depending on the server you sign in with a
  code by email, or with a name and a password.
- A **network account** (Signal, WhatsApp and so on) is the account you already
  have on that network.

They are unrelated. Signing out of, losing or deleting your Atrium account never
changes, disconnects or deletes a network account, and no network password,
session or message is ever sent to the sync server. Passwords of mailboxes only go
there, encrypted, when you turn that on (see [Mailboxes](#mailboxes)).

## What syncs and what does not

Synced, per item, so two computers can change different things at once:

| Item | Notes |
| --- | --- |
| Labels, and which chats have them | |
| Chat state | pinned, archived, low priority, muted, snoozed, mentions only, your own chat name |
| Contacts | which people you merged, the name you gave them, and of which account you see the photo |
| Bookmarks, reminders | a reminder that fired on one computer is gone on the others |
| Scheduled messages | sent exactly once, by the computer that made them (see below) |
| Settings and snippets | one key at a time, from a fixed list of known settings (look, notifications, privacy choices, snippets, per-chat choices). Settings that belong to one screen or computer (text size, compact mode, hotkeys, quiet hours) stay local unless you switch "Sync computer-specific settings" on. The address of an AI service, what gives the AI help on a computer and whether it completes your messages are never synced this way, and neither is anything that looks like a key, token or password: with your chats in the cloud [those are kept there](cloud.md#keys-and-settings). Which accounts you hide from All chats does sync. A key that is not on the list, or a value of the wrong kind, is refused when you save it and ignored when it arrives. Versions up to 0.3.0-beta.131 remove a setting they do not know; newer versions ignore such a removal |
| Chat backgrounds | your own pictures. Each goes as a copy of at most 180 KB; the device where you added it keeps the larger one. When your account is almost full they wait, so that the rest still syncs |
| Drafts | text only, not attachments. A draft you are typing in is never overwritten |
| Mailboxes | provider, name, sender name, address, colour, logo, order, group, notifications, username, servers or web address, and whose sign-in a shared mailbox uses. Not the mail, and not the password unless you turn that on (see [Mailboxes](#mailboxes)) |
| Networks you use | name, kind and on which of your computers each is connected |

Not synced, on purpose:

- **Network sign-ins and their keys.** Each computer links its networks itself.
  WhatsApp, Signal, Telegram and the others see every computer as a device of its
  own, with keys that belong to that device and move on with every message. The same
  session on two computers makes them undo each other's keys: messages can no longer
  be read, the network ends the session, and some networks block an account for it.
  So a copy would break what it is meant to save. After you sign in, Atrium shows
  "Connect these on this computer too" with one click per network, and the mailboxes
  that still need a password or a sign-in here. You can skip it and come back to it.
  Accounts can move to an Atrium that is always on, but only when you ask for it, and then
  they stop on this computer ([cloud.md](cloud.md#moving-the-accounts-of-a-computer)).
- **The sign-in of a web mailbox**, such as Outlook on the web (see [Mailboxes](#mailboxes)).
- **Mail.** Every computer gets it from the mail server.
- **Message history.** It comes from the networks, per computer, and what is
  available differs per network (some send history to a new device, some do not).
- **Attachments and media** of your chats.

## Mailboxes

Sign in to your Atrium account on a new computer and your mailboxes are there, in the
same order. What is left to do differs per kind.

**Gmail and IMAP.** The mailbox asks for its password once on each computer, unless you
turn on **Also sync mail passwords** (Settings, Account and sync; off by default). Then:

- The passwords of the mailboxes on that computer go into the account, encrypted like
  everything else. The other computers put them in their keychain. A computer with a
  password of its own that works keeps that one.
- The switch is per computer. Turning it on somewhere never makes another computer send
  its passwords; that one only uses what is there. Turning it off, on any computer, takes
  all mail passwords out of the account and turns it off everywhere. The computers keep
  the passwords they have.
- Whoever gets into the account can then read your mail too: a stolen computer that is
  signed in, or someone with your recovery key. Without the switch they cannot.
- Turning it off empties the records on the server, but not a copy of the server that
  somebody made before. If that matters, also change the passwords at your mail provider.
- A mailbox at a server on the computer itself, such as Proton Mail Bridge, always asks
  for its password: on another computer that is another program with another password.

**Microsoft 365 and Outlook.com.** The mailbox appears, and you press **Sign in** once on each
computer. The key that Microsoft gives stays on that computer, also with the switch on.

**Web mailboxes** (Outlook for work or school, outlook.com, Gmail on the web, an own
Exchange server). The mailbox appears, but you sign in on each computer, in the page of the
provider. The cookies of that sign-in never leave the computer where you signed in, because
the organisation behind the mailbox decides which computers may use it.

**Removing.** A mailbox that you remove goes away on your other computers too: the entry, its
password and the copy of the mail that Atrium kept. On the mail server nothing changes.
Joining an account never takes a mailbox away that was on that computer already, also when
the account once had it and it was removed there. Computers that each had the same mailbox
end up with one. "The same" is the same address of the same kind, and for a web mailbox the
same page.

**When the server changes.** A password belongs to one place: provider, servers and username
together. When one of those changes through sync, the other computers make the mailbox again
without a password, and ask for it. They name the server it goes to and say that another
computer changed it. The old password is never tried there. Only a password that came through
sync and was sealed for exactly that new place is used without asking. That way somebody who
can write in your account cannot have your computers send your mail password to a server of
their own.

What arrives is checked like what you type: the same rules for addresses, names, servers and
encryption, and it must be exactly what Atrium would have written. Anything else is left
alone, and the mailbox stays as it was.

## Signing in with a code by email

A server can use [Infaris Auth](https://docs.infaris.com/en/guard/hosting-auth) to
check who you are. You enter your address, type the code from the mail, and that is
it: a new address gets an account, a known one signs in. There is no password.

The code says who you are. It does not open your data, because neither the sync
server nor Infaris Auth has the key:

- A **new account** gets a recovery key, shown once. It takes the place of the
  password in everything below.
- A **new computer** also needs either the approval of a computer that is signed in,
  or the recovery key.
- Actions that ask for the password elsewhere (a new recovery key, signing out a
  computer and replacing the key) use the proof of the data key instead. After the
  key was replaced, the other computers need the new recovery key or an approval.
- If you have neither a computer nor the key, "Start over" works as described below,
  but only for whoever can read the mail of that address.

The account name on the sync server is `infaris:` and your user id at Infaris Auth.
The server does not store your address; Infaris Auth does, and sends the mail.
Atrium keeps the address on your computer to show it, and the token of the sign-in in
memory only, until you are in.

Accounts that were made with a password before the server switched keep it: "I have
an account with a password" on the first step leads to that form.

## How it is protected

- **Password**: Argon2id (3 passes, 64 MiB, 4 lanes) with a random salt per
  account, about 60 ms and 64 MiB on a recent 16-core computer (measured in a test,
  see below). HKDF splits the result into a login key (sent to the server, which
  hashes it again) and a wrap key (never sent). The cost is stored with the
  account so it can be raised. A client never accepts a cost below its own default
  or above a ceiling (8 passes, 256 MiB, 16 lanes), and never accepts less than it
  saw before for the same account on that server. A server that offers a cheaper
  derivation, or that changes its answer between asking for the salt and logging
  in, is refused before any login key is sent. This is tested with a server that
  lies.
- **Data key**: 32 random bytes, made on the first device. It is stored on the
  server only wrapped twice: with the wrap key and with the recovery key. Changing
  the password re-wraps it; the data key and the records stay.
- **Replacing the key (re-key)**: a new recovery key, "sign this computer out" with
  the password, and "also replace the key" when changing the password all make a
  new data key, seal every record again, send them to a staging area on the server,
  and swap them in one step. The server holds one staging per account. What is
  staged counts against the account's room (the same limit as the records). The swap
  is refused unless it names exactly the staged records (a hash over all of them
  is part of what the password or the proof covers), the count matches, nothing
  changed on another computer in between, and the staging was touched in the last
  15 minutes (an abandoned one is dropped). Another session cannot replace a
  staging that is running without the password or a proof. A stop half way changes
  nothing. The old data key, the old recovery key and any old copy of the
  database open nothing that is written after that. They still open what a
  server or backup holder copied earlier: a re-key cannot reach back. After the
  swap every other session of the account is read-only: the server refuses its
  pushes, approvals and password or key changes (`409 epoch_stale`) until that
  computer has signed in with the password once, so a computer that was off
  during the re-key can never write records under the old key. It keeps what was
  changed on it and sends it again under the new key. A record that cannot be
  opened (damaged, or written by something that never had the key) is left out of
  the new key and the person is told how many; it never blocks a re-key.
- **Records**: XChaCha20-Poly1305 with a random 24-byte nonce, padded to a
  multiple of 256 bytes. The associated data binds each blob to the account and to
  its record id, so a blob cannot be moved to another record or account. Record
  ids are HMACs, so the server learns neither the type nor the name of an item.
- **Proof of the data key**: actions that must not be possible with a stolen
  session alone (a new password without the old one, a new recovery key, deleting
  the account, a re-key) need either the password or a signature with a key
  derived from the data key. The signature covers a one-time challenge of the
  server, the kind of action and the exact data of the request, so it cannot be
  replayed or used for something else. The server stores only the public key.
- **Recovery key**: 14 groups of 4 characters (no 0, 1, I or O) with a checksum
  group, so a typo is caught on the spot. Making a new one is a re-key (above),
  and asks for the password: the old key stops working on everything new.
- **Passkeys** (only for [Atrium in the browser](web.md#signing-in)): the device gives the page a secret
  of the passkey (WebAuthn PRF), after it checked the person. A key derived from it seals the data key,
  and another one signs a challenge of the server. The server keeps the sealed data key and the
  public key, and never gets the secret, so it can open nothing with them. It does not check the signature of
  WebAuthn itself: the signature with the secret takes its place. A challenge works once and
  for 2 minutes. A passkey always gives the session of a browser, never that of a computer. A browser can only add one
  within 15 minutes of signing in and with a proof of the data key. A re-key, a recovery and a new
  password that signs out the others remove all passkeys. Whoever can use your passkeys, such as
  through your iCloud Keychain, can open your account in a browser.
- **Two-step verification** (optional): signing in with a password or the recovery key then also takes a
  code of an authenticator app (TOTP, a new one every 30 seconds) or one of ten backup codes. The server
  checks it, and asks only after the password or the key was right, so nobody else learns that it is on.
  Each code works once. The server keeps the secret of the app sealed with a key that is not in the
  database, and only hashes of the backup codes. A passkey and approving on another device take no code: both
  already need something you have. Turning it on or off takes a proof of the data key, and a browser cannot
  do it. Turning it off on a signed-in computer takes no code, so a lost phone does not lock you out there.
  Computers and browsers that are signed in stay signed in. This keeps people out of the account on the server; it adds nothing to the
  encryption, so somebody with a copy of the database and your recovery key does not need a code.
- **Approve on another device**: a new device can be approved from one that is
  signed in instead of typing a long key. The new device shows a 6-digit code and
  the person types it on the approving device; it is never shown there, and three
  wrong codes cancel the request. Atrium asks about it on every computer of the account;
  the one where you press **Enter the code** takes the request, the others can only deny it. That also works on a
  computer that shows the chats of [Atrium in the cloud](cloud.md) while the cloud is locked or cannot be reached. The exchange is an ephemeral X25519 key
  agreement. The new device commits to its key and a nonce when it asks; the
  approving device pins that commitment before it offers its own key, and only
  then does the new device open it. A server in the middle cannot pick a key that
  gives a matching code, because it would have to know the approver's key in
  advance (tested with a server that swaps the key at that point). That protects the approving side.
  The new device cannot tell by itself who answered: a hostile server could answer in the place of your computer, with a
  data key of its own that it can read everything with. So the new device asks whether your other
  computer said that the code is right, and keeps nothing before you say yes. The data key,
  the session token and the account's password cost travel sealed with the agreed
  key; the server keeps only a hash of the new device's token. (A server that wanted a session could make its own, so this limits what a copy of the database gives, not what a hostile running server can do.)
- **On the device**: the session token and the data key are kept in
  `credentials.json` in the `sync` folder of the core's data folder. On Windows the file is sealed with DPAPI
  (bound to your Windows user; Atrium adds a fixed value that is
  in its source code and is not a secret, so DPAPI is the only protection), so a copy
  of the folder on another account or computer is useless. The network sessions there have a key of their
  own (`core-key.json`, see [privacy.md](privacy.md#network-sign-ins)). On Linux the app seals it with a random key
  that your keyring protects (`core-key.json`, through Electron `safeStorage`); the core gets that key
  over a pipe. When the keyring is locked, Atrium says so and leaves the file alone. Without a keyring, and
  on macOS, it is only readable by your user (mode 0600), the same as other secrets Atrium keeps. An
  [always-on Atrium](always-on.md) can seal it with `ATRIUM_CREDENTIALS_KEY`. A person or
  program running as you can still get at it.
- **The data key stays on your devices.** It only leaves them sealed: for the server under your
  password or recovery key, and for a new device that you approve. The one exception is turning on
  [Atrium in the cloud](cloud.md), which works with it in memory. Turning that off, unlocking it and
  deleting the account never send the key (tested with a sync server that names an address of its
  own).
- **Sessions**: a device that has not been seen for 180 days (server setting) is
  signed out and asks for the password once. A browser is signed out after 30 days without use and
  180 days after it signed in. The server knows which sessions are of a browser and which are of the
  cloud, and lets those only use the few routes they need (`sessionkind.go`). A new password that
  signs out the others, and a recovery, also end their open connections at once.
- **Transport**: the apps refuse plain `http` except for `localhost`. The server
  itself speaks plain HTTP and expects a proxy that ends TLS.
- **Clocks**: the app learns how far its clock is from the server's (from the
  `Date` header, up to 10 years) and stamps changes with the corrected time. A
  stamp that arrives more than 5 minutes ahead of correct time is brought back to
  that, so a computer with a wrong clock cannot win every later edit.

### Forgot your password

1. Another signed-in computer can set a new password (no old one needed).
2. Otherwise use the recovery key. It sets a new password and gives you a new
   recovery key. With two-step verification on it also asks for a code.
3. If everything is lost, "Start over" removes only the encrypted sync data on the
   server, after a waiting time: 30 days by default, or 1 hour if you can show
   the old password or the recovery key (for example when only the account is
   wanted back). With two-step verification on it is always the long time. Any sign-in or any signed-in device during that time cancels it
   and tells that device ("a start over was cancelled"), so you will not see the
   request waiting on a signed-in computer. Networks and messages on a computer
   that still works are never removed.

If the password, the recovery key and every signed-in computer are gone, nobody
can recover the synced data. That is what end-to-end encrypted means here.

### After a password or key change

Other computers keep working after a normal password change. If you choose to sign
the others out, or recover with the recovery key, each of them asks once for the
new password and then continues with the same data. A computer never shows
unreadable data and never silently stays on an old key: until it can read the
account, it applies nothing and sends nothing. After a re-key the other computers
stay shut out until they get the password once. What was changed on a computer
in the meantime stays on it, and is sent after that.

## Sign out, delete

- **Sign out** asks whether to keep networks, mailboxes and messages on this computer (the
  default) or remove them. Removing them here leaves your other computers as they are. Atrium never disconnects networks by surprise. Scheduled
  messages made on another computer are taken off this computer's list, because it
  could not send them.
- **Delete account** removes the encrypted data and the account from the server.
  Every computer keeps what it has, and network accounts are untouched.

## Scheduled messages

A scheduled message is sent by the computer that made it, and only by that one.
Other computers show it and can edit or cancel it, but their scheduler skips it.
If the computer that made it is off or gone at the time, it is sent when that
computer is next online, not by another one. The computer marks it as sending
before anything leaves, and removes it when the network took it; the removal
syncs. If the program ends in between, the message is not lost and not sent a
second time on its own: after the restart it stays on the list as "This message
may not have been sent", and the person chooses "Send again" or "Discard". "Send now" from another computer is refused with a clear message, so a
message is never sent twice; change the time or cancel it there, or use the
computer that made it.

## How often a computer asks

Every change on one computer wakes the other computers of the account, which then
read once or twice. A change is sent a moment after you make it (0.15 seconds), so it is
usually on the other computers within half a second. While changes keep coming, such as
when a network loads its history, they are sent together, at least about every 8 seconds.
The server pauses briefly after a wake-up (a twentieth of a second), so a burst of writes
is answered once. Reading is limited per computer (300 calls
a minute) and per account (3000 a minute, for a runaway program); ten computers
that follow steady writing stay far below that. If a limit is hit anyway, Atrium
waits a few seconds and tries again, without showing an error.

## Conflicts

Each item is a record made of fields, and each field carries a hybrid logical
clock (wall time, a counter and a device id). Merging two copies keeps, per field,
the one with the higher stamp, and deletions are tombstones. Merging is
commutative, associative and idempotent, so devices that were offline, saw changes
in another order or have clocks that are off still end up identical. A device's
clock never goes back and adopts the stamps it sees (after the clamp described
under "How it is protected"), so a change made after seeing another one always
wins even if the local clock is wrong. A computer whose clock is far off is
corrected by the server's time, tested with one that is a year ahead. One
limit: if the server's time is not available at all (a proxy that removes the
`Date` header), a computer with a far-off clock still writes odd stamps; the
others read them as at most 5 minutes ahead, and that computer can fall out of
step until its clock is fixed.

On the first sign-in the two sides are merged and neither loses anything; what was
already on a computer never beats something someone deliberately changed on
another one.

The server keeps one counter per account. Every pull asks for "after revision N
with tag T". If the server does not recognise the tag (an older backup was
restored, or old history was trimmed) it says so and the client pulls everything
again and pushes what the server lacks. Nothing is lost, and the app shows a short
notice.

### A server that goes back without saying so

Each device remembers the highest revision it has seen. If the server later shows
a lower one, or sends older versions of records the device already has, without
announcing a new history (a restore it did not report, or someone with access to
the server), the device pauses syncing and shows "The server shows older data than
before" with a "Keep syncing anyway" button. Nothing is changed or sent until the
person accepts. This is tested with a server that lowers the revision and with one
that replays old records. What it cannot do: a brand-new device has no memory, so
it cannot know that what it is given is old; a server that simply withholds new
records, or deletes records and keeps the history consistent, looks the same as a
quiet account. Withholding is not detectable.

## Running the server

One static binary (`core/cmd/atrium-sync`), no CGO, SQLite inside. Exactly one
instance per data folder.

```
go build -o atrium-sync ./cmd/atrium-sync     # in core/
ATRIUM_SYNC_INVITE_CODE=... ./atrium-sync
```

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Listen on `0.0.0.0:PORT` |
| `ATRIUM_SYNC_ADDR` | | Full listen address, overrides `PORT` |
| `ATRIUM_SYNC_DATA` | `./data` | The one writable folder |
| `ATRIUM_SYNC_SIGNUP` | `invite` | `invite`, `open` or `closed`. In `invite` mode with no code set nobody can sign up |
| `ATRIUM_SYNC_INVITE_CODE` | | Code people enter when they create an account |
| `INFARIS_AUTH_URL` | | Sign in with a code by email, through this Infaris Auth project. Without it accounts have a name and a password |
| `INFARIS_AUTH_KEY` | | The publishable key of that project (`ifr_pk_...`). Every app gets it, so a secret key is refused. Both names also work with `NEXT_PUBLIC_` in front, as Infaris Hosting sets them |
| `ATRIUM_SYNC_QUOTA_MB` | `50` | Per account. A record counts for at least 256 bytes |
| `ATRIUM_SYNC_MAX_DATA_MB` | `2048` | Writes are refused at 95 % of this size of the data folder. `-1` removes the limit |
| `ATRIUM_SYNC_MAX_ACCOUNTS` | `1000` | Most accounts when sign-up is `open` (invite mode is limited by the code). `-1` removes the limit |
| `ATRIUM_SYNC_SESSION_DAYS` | `180` | A device not seen for this long is signed out |
| `ATRIUM_SYNC_TRUSTED_PROXY` | none | Addresses or ranges (CIDR) of your proxy, comma separated; only from these is `X-Forwarded-For` believed. See "Behind a reverse proxy" |
| `ATRIUM_SYNC_RESET_DAYS` | `30` | Waiting time of "Start over" without proof (with the password or recovery key it is 1 hour) |
| `ATRIUM_SYNC_SNAPSHOT_HOURS` | `6` | Consistent backup copy interval, `0` is off |
| `ATRIUM_SYNC_WEB` | | Folder with [Atrium in the browser](web.md), served on `/`. Empty: no page |
| `ATRIUM_SYNC_PAGE` | | Address where newer versions of that page stand, such as `https://page.example.org`. The server takes them [without a restart](web.md#a-new-page-without-a-restart). Empty: only the page in `ATRIUM_SYNC_WEB` |
| `ATRIUM_SYNC_PAGE_KEYS` | | The public keys that those versions have to be signed with, comma separated |
| `ATRIUM_SYNC_PUBLIC` | | The one address whose front page [search engines may list](web.md#search-engines), such as `https://atrium.example.org`. Empty: nothing is listed |
| `ATRIUM_SYNC_CLOUD` | | Address of [Atrium in the cloud](cloud.md) for the accounts of this server. Empty: not offered |
| `ATRIUM_SYNC_MOVED` | | The old and the new address of the page in the browser, with a space between them. The old one then offers to [move browsers along](web.md#moving-to-another-address) |

Limits that always apply: wrong passwords and wrong recovery keys are delayed
per account name and per address (an address that the account used before gets a
more generous allowance, and a stranger cannot lock the owner out), sign-up is
limited per address, requests of a signed-in account are limited per account, and
pairing requests are limited per account name and address with no global cap. If
many clients arrive from one address (a proxy that is not configured), see
"Behind a reverse proxy": they are not lumped into one strict allowance silently.
There are no paid limits and no analytics, and the server itself sends no email. Logs contain no request
bodies and no account names or addresses. The one
exception is the warning about a proxy that is not configured: it names the address of that
proxy (never of a client).

### Read-only container

`core/Dockerfile` builds the image (`docker build -t atrium-sync core`), and
`Dockerfile` in the root the one that also has [Atrium in the browser](web.md); `deploy/sync/`
has compose examples and an `.env.example`. The container runs as a non-root user with a read-only
root filesystem. Only `/tmp` (tmpfs) and the one data folder are writable. SQLite
uses write-ahead logging with temp files in memory, so it needs nothing else.

- **Session token alone**: signing out another device, approving a new one, confirming the
  recovery key and changing keys all need the password or a proof made with the data key,
  so a stolen token cannot do any of them.
- **Busy database**: when the one writer is taken for more than 15 seconds the answer is
  `503 busy`; the app waits quietly and tries again.
- **Full disk**: writes are refused with `507 storage_full` and a clear message in
  the app; reading and signing in keep working and nothing is corrupted.
- **Shutdown**: on `SIGTERM` the server stops taking requests, finishes the ones
  in progress (8 seconds), checkpoints the write-ahead log and exits. Apps
  reconnect with random delays and lose nothing; their queue waits.
- **Proxy**: the server listens on plain HTTP behind a proxy that ends TLS
  (`deploy/sync/compose.proxy.example.yml` with `Caddyfile.example` is a working
  setup with automatic certificates; see "Behind a reverse proxy"). Long
  polls last at most 25 seconds and then answer, so they stay under typical proxy
  idle timeouts. If long polls keep failing the app falls back to normal polling
  (about every 20 seconds). [Atrium in the browser](web.md) needs WebSockets through
  the proxy; syncing does not.
- **Health**: `GET /healthz` (or `GET /`, for uptime monitors that check the bare address), or `atrium-sync -healthcheck` for container checks.

### Behind a reverse proxy

The server sees the address of whatever connects to it. Behind a proxy that is the
proxy, so every client would look like one address and share one allowance of
attempts. Tell the server which peers are proxies and it reads the client from
`X-Forwarded-For`:

- `ATRIUM_SYNC_TRUSTED_PROXY` takes addresses and ranges, for example
  `172.28.0.0/24` or `203.0.113.7, 10.0.0.0/8`.
- The header is only believed from those peers. Entries are read from the right:
  the first address that is not itself a trusted proxy is the client, so an address
  a client wrote at the left of the header is never used. An entry may be written
  `1.2.3.4`, `1.2.3.4:5678`, `[2001:db8::1]:443` or with an IPv6 zone (the zone is
  dropped). At the first entry that cannot be read as an address the search stops and
  the proxy's own address is used: whatever stands to the left of it cannot be trusted.
- **Required behind a proxy.** Without it every client counts as the proxy's address.
  That fails on the safe side (one shared allowance of wrong passwords, so a bot can make
  logins for one name wait for everybody behind the proxy), and the server says so:
  a warning at startup when the variable is empty, the same warning in the log (repeated
  every hour while it lasts) and a `hint:` line in the `/healthz` answer. A wrong value,
  such as a range that does not contain the proxy, looks the same.
- The compose example puts the proxy and the server on a private network with a
  fixed range and sets the variable to it; only the proxy is published. Copy
  `.env.example` to `.env` and `Caddyfile.example` to `Caddyfile`, put your domain in
  it and run `docker compose -f compose.proxy.example.yml up`. (Not built or run
  in testing: Docker was not available.)
- **A managed container host, where the proxy address is not known in advance**:
  start the server with the variable empty and send one request to the public
  address (open `/healthz` in a browser). The proxy adds `X-Forwarded-For`, the server
  sees it coming from an address it does not trust and logs one warning, once,
  with the exact line to use: `ATRIUM_SYNC_TRUSTED_PROXY=<address>/32`. Proxies of such
  hosts are usually a pool, so use the private network that contains it (for example
  `10.0.0.0/8` or what the host documents), not the single address. Only do this when
  nothing but the host's proxy can reach the container: someone who can connect to it
  directly from inside that network could write the header themselves.
- **Until it is set**: a private address (10/8, 172.16/12, 192.168/16, 100.64/10,
  loopback, link-local) that sends forwarded-for headers is probably a proxy, but
  the header is not believed, because anyone could write it. All its clients count
  as one address. That address gets 20 times the usual allowance for plain requests, so
  one bot cannot keep everybody else from using the service. The allowance for wrong
  passwords, recovery keys and invite codes is not widened: it stays as strict as for
  any one address. A public address that sends the header gets no extra room.

### Backup and restore

The data folder is the database (`sync.db`, `-wal`, `-shm`), the server key
(`server.key`) and `snapshots/sync.db`. A plain file copy of a database that is
being written can be inconsistent, so the server writes a consistent copy to
`snapshots/sync.db` every few hours (`VACUUM INTO`) and at start. Back up the whole
folder daily; to restore, stop the server, put the folder back and, if the main
database looks damaged, replace `sync.db` with `snapshots/sync.db` and delete the
`-wal` and `-shm` files. Keep `server.key` with the database: it is the secret
used to hash logins, and without it nobody can sign in.

After restoring an older copy, devices that are ahead notice that the server's
revision went back, show a notice, and push what the server lacks. This is tested.

## What a server operator sees

The account name you chose (with Infaris Auth: a user id, not your address), when the account was made, how many records and bytes
it holds, the sign-in times and the generic platform label of each device (for
example "Windows computer"), and your IP address while a request is handled (kept
in memory for rate limiting, and as a one-way hash for "known address" checks,
not logged). Device names, networks, chat names and everything else are inside
sealed records. With [Atrium in the browser](web.md) turned on it also sees which devices
are connected to each other and how much passes between them, not what.
A photo for a [notification](web.md#notifications) is in its memory for at most 12 hours, sealed: it sees the size and when a browser gets it.

## Threat model

Protects against: a curious or compromised server or backup reading content; a
network observer (with TLS); a stolen database dump being cracked without the
password (Argon2id, per-account salt, a cost the client refuses to lower); a
server that tries to move or mix records between records or accounts; a server
that lies during device approval (see above); a server or a stolen session alone
changing the password, the recovery key or deleting the account (these need the
password or the data key); a server that serves older data than a device has seen
(detected, with the limits below); a computer with a wrong clock deciding every
later edit.

### A stolen database or backup

What the holder gets: account names, sizes, times, a salted Argon2id derivation of
a login key (hashed again with the server's own secret, so without `server.key`
nothing can even be checked), the data key wrapped with the password and wrapped
with the recovery key and each passkey, and the sealed records. To read anything they must guess the
password (the recovery key has 13 random groups, 256 bits, and is not guessable). After the
account owner replaces the key, what was copied earlier stays readable by whoever
could open it: only data written after the re-key is protected from a copy of the
old state. If you suspect a copy exists, change to a long password and replace the
key.

### A stolen device that is unlocked (or malware as you)

Whoever can use the app on an unlocked computer, or read your user's files, has
everything that computer has. For sync that is the session and the data key: they
can read all synced data, change it, change the password, make a new recovery
key, delete the account and approve other computers, because the data key proves
the account. A [passcode](privacy.md#on-your-screen) in the app, off by
default, only covers the screen: it encrypts nothing. The same device also holds
the message history in clear and the network sessions (`core/bridges`), which the
app opens by itself, so the
networks and the local messages are exposed too, and sync is the smaller part of
it. What to do if it happens: from another computer remove the lost one with the
password ("Your computers", Sign out, which replaces the key so the copy cannot read
what is written after), change the password, and on each network sign out the
linked devices (Signal, WhatsApp and so on) because Atrium cannot do that for
you. What the thief already copied stays copied. Full disk encryption and a
screen lock are the real protection here.

A session token alone (a leaked log, a stolen token without the computer) is
weaker than that: it can read the encrypted records and sign out its own device,
but it cannot sign out another computer, confirm a recovery key, change the
password or approve a pairing without the password or the data key. Signing out
another computer asks for one of them, and a session from before a key
replacement is refused for these actions until its owner enters the password once.
(The app proves it with the data key it already holds, so signing out a computer
without typing the password still works; the app then advises replacing the key.)

Does not protect against:

- With Infaris Auth, **the sync server using your sign-in token**. The app shows it to
  the server you chose, which could pass it on until it runs out (15 minutes). The
  token opens no data: that takes the recovery key or a signed-in computer.
- With Infaris Auth, **somebody who can read your mail**. They cannot read synced
  data, but they can ask for an approval (deny what you did not start) and
  request a start over, with the same waiting time as below.
- A **malicious server withholding or deleting** records, or serving an old
  state. Old blobs cannot overwrite newer fields (merging only moves forward), but
  deletion cannot be proven. A device that has seen a newer revision notices and
  pauses; a new device cannot.
- A **weak password**. Offline guessing of a stolen database is limited only by
  Argon2id and the password. The minimum is 10 characters.
- **Malware or another user on your computer**: the data key sits in a file that
  only your user can read, sealed with DPAPI on Windows. Anything running as you
  can read it.
- A **device that was signed out but not re-keyed**: it keeps the old data key. It
  is signed out of the server, but a copy of old data it held stays readable to it.
  The app advises replacing the key.
- The **server owner seeing the account name**, sign-in times and sizes.
- A person who can read your screen while you approve a device: type the code and
  only approve a device you started yourself.
- **Lock-out of a known name**: repeated wrong passwords delay sign-in for that
  name from an address the account did not use before; from addresses it used,
  the allowance is larger. A stranger can slow down a sign-in from a new place,
  never get in and not lock out your usual computers.
- **Start over** cannot be authenticated (the point is that everything is lost),
  so without the password or recovery key it is protected only by the 30-day
  waiting time and by being cancelled whenever a signed-in device is online.

Where an outside review should look: `core/internal/sync/crypt` (key derivation,
wrapping, record sealing, proofs, pairing), `core/internal/syncserver`
(authentication, throttling, the start-over time lock, pairing, the re-key swap
and the reset/restore logic), `core/internal/sync` (merge rules, the settings
allowlist, rollback detection, `credentials.json` handling) and the HTTP surface
in `core/internal/api/sync.go`. For mail passwords: `maildomain.go` there and
`core/internal/mail/syncapi.go`. Run the tests in `core/internal/sync`
(`e2e_security_test.go`, `e2e_mail_test.go`) and `core/internal/syncserver` (`internal_test.go`): they are
the attacks of an earlier review, kept as tests.

### What was measured

The whole sync suite ran once with the production password cost
(`ATRIUM_TEST_PROD_KDF=1`). One derivation took about 60 ms and 64 MiB on a
16-core development computer; expect a few hundred ms on a slow laptop. A test
also puts the server behind a TLS proxy that cuts idle connections after 60 s
(`ATRIUM_TEST_PROXY=1`): changes still arrive through the long poll and a push
after 65 s of idle works on a connection that was cut. The Docker image has not
been built or run.

## Record format

A record is JSON inside the sealed blob: `{"t": type, "k": key, "f": {field:
{"v": value, "h": stamp}}, "x": tombstone stamp}`, format byte `1`. Types are
`label`, `chat`, `ident`, `mark`, `rem`, `sch`, `net`, `dev`, `set`, `mbox`, `mopt` and
`mpass`. A new type is just a new `t`; old clients store but ignore types they do not know.

`mbox` is a mailbox, named by its kind, address and web page. Provider, servers and username
are one field (`at`), so merging can never make a server out of two halves. `mopt` says
whether passwords are in the account. `mpass` is the password of one mailbox together with
the `at` it is for, sealed once more inside the record with the same data key: clients keep
the values they saw in `sync.db`, and a password must not be readable there. Taking a
password out empties the field, because a tombstone alone would leave the value in the
record.

## Optional: syncing message history (not built)

Today messages come from the networks per computer. A history sync would be
optional, off by default and end-to-end encrypted. What it would take:

- **Size and quota**: text is small but history is large (a busy account is
  hundreds of MB over years, more with media). It needs its own, much larger
  quota, a per-chat choice of how far back to go, and attachments left out or
  stored separately with a hard cap. The 256 KiB record limit means one record per
  small batch of messages, not per message.
- **Format**: records of the same format, type `msg`, keyed by network, account,
  chat and a time bucket, so a chat is a few hundred records that can be fetched
  and merged independently. Edits and deletions are fields and tombstones as today.
- **Ordering**: network timestamp plus the network's own message id is the order,
  not arrival order; the merge must be idempotent so a message that comes from the
  network and from sync becomes one.
- **Search**: the server cannot search sealed data, so search stays local. A
  computer that has not downloaded a chat cannot search it. A searchable
  encrypted index would leak patterns and is not proposed.
- **Risks**: a bigger, longer-lived pile of ciphertext that the password and the
  recovery key protect for years; deleted or disappearing messages would live on in
  backups unless deletions are synced and honoured everywhere; a lost key means a
  lost history; storage cost falls on whoever runs the server. It must be a clear
  opt-in per network, say what leaves the computer, and never be on by default.
