# An always-on Atrium

Normally your networks are connected on your computer, and a second computer connects them again
for itself. An always-on Atrium is the other way: one Atrium runs on a server of your own, your
networks are connected there **once**, and the app on every computer and every browser shows the
same accounts, chats and messages. It works while your computers are off, and you can connect a
network from the browser. If one of your computers is on when you need your chats, you do not need
this: another computer can [show the chats of that one](web.md#on-your-other-computers).

It is optional and nothing changes until you set it up. You run it yourself. The owner of a sync
server can also run one for its accounts: see [cloud.md](cloud.md).

## Read this first

- **Whoever manages the server can read your messages.** They are stored there in clear, together
  with the sign-ins of your networks. The connection to it is end-to-end encrypted; the disk is
  not. Use a server that only you manage, with an encrypted disk.
- The networks see a new device that connects from the address of the server. Some of them trust an
  address in a data centre less and may ask you to confirm it, or sign you out. The
  [risks per network](faq.md) are the same as in the app.
- Whoever gets into your browser session can read and answer your chats, and here also connect and
  remove networks. Only stay signed in on devices that are yours.
- Signal is not in the image.

## Setting it up

You need an Atrium account ([sync.md](sync.md)) with one computer signed in, and a sync server that
serves [Atrium in the browser](web.md).

With Docker, from a copy of this repository:

```sh
cp deploy/always-on/compose.example.yml deploy/always-on/compose.yml
cd deploy/always-on
docker compose run --rm atrium login -server https://sync.example.org
docker compose up -d
```

Without Docker, as a user of its own:

```sh
cd core && go build -o atriumd ./cmd/atriumd
export ATRIUM_DATA=/var/lib/atrium
./atriumd login -server https://sync.example.org
./atriumd serve
```

`login` asks for your account name, or for your email address and the code you get by email. Then
it shows six digits. Open Atrium on your computer, go to Settings, Account and sync, and type them
there. When your computer says that the code is right, answer `yes` to the question of `login`. Your password and your recovery key are never typed on the server.

| Command | |
| --- | --- |
| `atriumd login` | Adds the server to your account. `-server` is the sync server, `-name` what it is called in the app. |
| `atriumd serve` | Connects the networks and takes connections of your own account. Stop it with Ctrl+C or SIGTERM. |
| `atriumd erase` | Signs out of every network and of the account, and removes all data. It asks first. |

Set `ATRIUM_CREDENTIALS_KEY` for all three to seal the Atrium sign-in on the disk, so that a copy
of the disk does not open your account. It is 32 random bytes in base64, such as from
`openssl rand -base64 32`. Keep it with the secrets of your server, not next to the data. Without the
right key Atrium does not start and removes nothing; if it is lost, run `atriumd login` again. The
messages and the sign-ins of the networks are **not** sealed with it: use an encrypted disk.

All three take `-data-dir` (or `ATRIUM_DATA`) and `-log-level`, and one of them at a time can use
the folder: stop the container before `login` or `erase`.

## Using it

- **In the browser**: sign in on the address of your sync server. The always-on Atrium is at the
  top of the list. Add account connects a network there.
- **In the app**: Settings, Cloud and browser, **Which chats this app shows**. Choose the always-on
  Atrium and every window shows its chats. Choose This computer to go back; nothing is lost or
  copied either way. A computer without networks of its own shows it by itself after you sign in,
  when it is the only one and has accounts.

Instagram, Messenger, Slack and others that sign in through a web page need a window that only the
app can open. Choose the always-on Atrium in the app and connect them there; the browser shows
them right after. Snapchat cannot run on a server, because it needs the app itself all the time. Its chats can
[show beside the others](cloud.md#the-chats-of-this-computer-beside-it).

To take the accounts of a computer along, with their chats, use **Move your accounts** in the same
place: see [cloud.md](cloud.md#moving-the-accounts-of-a-computer).

Your [calendars](calendar.md#in-the-cloud) can be there as well. They are stored in clear, like the messages, with
their passwords in a file that only the user of Atrium can read. It only reaches calendars on the
internet, not those in the network of the server.

Networks that you do not move stay connected on the computer. Sign them out there if you
do not need them twice: some networks limit the number of devices.

While an app shows the chats of an always-on Atrium, these still belong to the computer
itself: your mail, backups, the Atrium account and desktop settings. Without a connection to the
server the app shows no chats, and tells about new mail only once it is back.

AI agents on the computer work in the chats that the app shows, so in those of the always-on Atrium.
What they may do, and the questions they ask you, stay on the computer: see
[ai-agents.md](ai-agents.md#with-atrium-in-the-cloud).

## Stopping

Sign the server out in the app, under **Your computers**. It ends its connections right away, stops
and does not connect any network again, also not after a restart. The data stays on the server
until you run `atriumd erase` there. A server that was switched off when you signed it out finds out
before it connects anything, provided that it can reach the sync server.

Make backups of the data folder only while it is stopped, and treat them like the server itself.

## How it is protected

- **It opens no port.** It connects out to the sync server and to the networks, and nothing can
  connect to it. There is no local API either.
- What a browser or app asks goes through the connection of [web.md](web.md#how-it-works): sealed from
  end to end with keys that the sync server does not have.
- Only a fixed list of routes is allowed (`core/internal/api/remote.go`). On top of what a browser
  may do with a computer that is connecting and removing networks, taking in accounts that move there,
  connecting, changing and removing calendars, taking in those that move there, saving and using the keys for GIFs and the AI service (they never come back out), and cleaning up files. Your
  account, its password and other devices cannot be changed through it.
- An answer from it is not trusted by the app either: the local core sets its own content security
  policy and only shows safe media types.
- The folder belongs to one account. Another account cannot sign in on it without `erase`.
- The image has one program in it, runs without root and works with a read-only file system and
  without any capability.

The code: `core/cmd/atriumd/alwayson.go` (commands), `core/internal/webaccess` (both ends of the
connection) and `core/internal/api/follow.go` (the app that shows it).
