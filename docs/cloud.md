# Atrium in the cloud

With Atrium in the cloud your chats keep working when all your computers are off. The owner of your
sync server runs an [always-on Atrium](always-on.md) for your account: your networks are connected
there once, and every browser and computer shows the same chats.

It is optional and off until you turn it on. It is only offered when the owner of the sync server
set it up.

## Read this first

- **Whoever runs the service can read your messages.** They are stored there, together with the
  sign-ins of your networks, and are not end-to-end encrypted there. The service also gets the key of
  your account, so it can read what your account syncs, including the passwords of mailboxes if you
  turned that on. Without the cloud, nobody but you can.
- The networks see a new device that connects from a data centre. Some trust that less and may ask
  you to confirm it, or sign you out. The [risks per network](faq.md) are the same as in the app.
- Signal and Snapchat are not available there. Mail stays on your computers.

If you do not want this, run an [always-on Atrium](always-on.md) on a server of your own, or keep
[your computer on](web.md).

## Using it

- **In the app**: Settings, Account and sync, **Atrium in the cloud**. Then choose it under **Which
  chats this app shows** and connect your networks.
- **On a new computer**: sign in with the same account. When your accounts are in the cloud, the app
  shows those chats by itself. It does not when networks are connected on that computer, when you chose
  This computer before, or when you have more than one always-on Atrium: choose it then under **Which
  chats this app shows**.
- **In the browser**: sign in. When none of your computers can be reached, the page offers it. It is
  also in Settings, Account and sync.

Networks with a sign-in page of their own, such as Instagram and Slack, need a window that only the
app can open: connect those from the app, or move them there.

**Turning it off** signs out of the networks there and removes everything from the server. When you
sign it out under **Your computers**, or replace the key of your account, it stops and keeps the
chats for 30 days, so you can turn it on again. After that they are removed. Your computers follow by
themselves: they show the cloud again when you turned it on again, and their own chats when you turned
it off. Deleting your account
turns it off as well. Backups of the server can keep it for some days longer.

### Moving the accounts of a computer

Settings, Account and sync, **Move your accounts** takes the accounts of the desktop app to the cloud,
or to an [always-on Atrium](always-on.md) of your own. You choose which networks. Their sign-ins,
chats, messages and planned messages go along, so you connect nothing again.

- It is a move, not a copy. The same sign-in in two places makes the networks sign you out, so the
  accounts stop on the computer before they start there. The chats of until then stay readable on the
  computer.
- The accounts are off while they move. If it fails, or you stop it, they go on working on the
  computer. If everything was sent but there is no answer, they stay off there until it is certain
  who has them.
- A network can still sign you out, because you suddenly connect from a data centre. Then connect it
  again there.
- Photos and other files follow afterwards while Atrium is open, the small ones first. Files over
  256 MB stay behind.
- Your rules for chats and the words that always notify do not go along. Set them again there.
- A network goes as a whole, and only when it is not connected there yet. Signal, Snapchat and mail
  stay on the computer.
- There is no button to move them back. Turning the cloud off signs the networks out; connect them on
  the computer again after that.
- Both sides need this version of Atrium or newer.

## Running it

The service is `atriumd cloud`. Run it next to a sync server that serves
[Atrium in the browser](web.md), on an address of its own with https:

```sh
docker build -f deploy/cloud/Dockerfile -t atrium-cloud .
```

See `deploy/cloud/compose.example.yml`. Then set `ATRIUM_SYNC_CLOUD` on the sync server to the address
of the service. That is what makes the choice show up in the app and the browser.

| Variable of the service | |
| --- | --- |
| `ATRIUM_CLOUD_SYNC` | Address of the sync server. Only its accounts are accepted. Required. |
| `ATRIUM_CLOUD_MAX` | Most accounts (default 25). When it is full, nobody new can turn it on. |
| `ATRIUM_DATA` | The data folder. |
| `ATRIUM_CREDENTIALS_KEY` | Seals the Atrium sign-ins on the disk, see below. 32 random bytes in base64, such as from `openssl rand -base64 32`. |
| `ATRIUM_MAX_FILE_MB`, `ATRIUM_MIN_FREE_MB` | Largest file that is kept, and the free space below which nothing is downloaded by itself. |
| `GOMEMLIMIT` | Memory aimed for by each account and by the service itself, such as `200MiB`. |
| `PORT` | Default 8080. |

- Run exactly one instance, on a disk that stays, with room for the media of everybody.
- Every account is a process of its own. Measure the memory with a few real accounts before you raise
  `ATRIUM_CLOUD_MAX`.
- There is no limit per account to the disk it uses.
- You keep messages of the people who use it, and of the people they talk to. Sort out what privacy
  law asks of you before you offer it to others.
- A backup has everything in it that the server has, and keeps it after somebody turned it off.

### The key for the sign-ins

For every account the service keeps a session and the data key of that account. Without
`ATRIUM_CREDENTIALS_KEY` they are plain files that only the user of the service can read. With it they
are sealed, so a copy of the disk or a backup does not open the accounts. The messages and the sign-ins of
the networks are **not** sealed with it: keep using an encrypted disk.

- Keep the key with the secrets of your server, not next to the data and not in the backup of it.
- Sign-ins that are there already are sealed the next time the service starts.
- Without the right key the accounts do not start, and nothing is removed. If the key is lost, everybody has
  to turn the cloud on again. There is no way yet to replace the key.

## How it is protected

- The service takes three requests: how it is, on and off. The chats never go through it, and neither
  do accounts that move there; they use the sealed connection of [web.md](web.md#how-it-works).
- Every request is checked with the sync server. On and off also need the data key of the account, so
  a stolen session alone is not enough. A session for the cloud takes a proof of that key as well.
- Every account has a process, a folder and a database of its own. They run as the same system user, so
  this keeps mistakes apart, not somebody who takes over the server.
- Only the page of the sync server may call it from a browser.

The code: `core/cmd/atriumd/cloud.go` (service), `core/internal/sync/cloud.go` (app),
`core/internal/move` (moving accounts, both sides) and
`app/src/renderer/src/web/account.ts` (browser).
