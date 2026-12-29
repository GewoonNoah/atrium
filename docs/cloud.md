# Atrium in the cloud

With Atrium in the cloud your chats keep working when all your computers are off. The owner of your
sync server runs an [always-on Atrium](always-on.md) for your account: your networks are connected
there once, and every browser and computer shows the same chats.

It is optional and off until you turn it on. It is only offered when the owner of the sync server
set it up.

## Read this first

- **What is stored there is encrypted, and only your devices can open it.** Messages, files and the
  sign-ins of your networks are sealed with a key that is not on the disk. Whoever finds the disk or
  a backup has nothing to read.
- **While it runs, the server has that key in its memory.** The networks need it: it has to open your
  messages to receive and send them. Whoever takes over the running server, or changes its
  program, could read along, and could read what your account syncs, including the passwords of
  mailboxes if you turned that on. It is not end-to-end encrypted in that sense. Without the
  cloud, nobody but you can read anything.
- **After the server starts again, one of your devices has to open Atrium.** Until then no messages
  come in and nothing you planned is sent. An open app or browser page gives the key back by itself,
  within seconds while it shows the chats of the cloud, and otherwise within a few minutes.
- The networks see a new device that connects from a data centre. Some trust that less and may ask
  you to confirm it, or sign you out. The [risks per network](faq.md) are the same as in the app.
- [T3 Code](t3code.md) works there through T3 Connect, while the computer with your projects is on. The
  cloud then keeps a key with which agents can work on that computer: read
  [what that means](t3code.md#before-you-connect-it-to-a-server) first.
- Your [calendars](calendar.md#in-the-cloud) can be there too. Their events and sign-ins are then sealed like
  your chats, and readable for the running server in the same way.
- Snapchat is not available there, but can [show beside it](#the-chats-of-this-computer-beside-it). Signal is in the service of Infaris, but not in an image you
  [build yourself](#running-it). Mail stays on your computers. The browser can [show it
  from there](web.md#mail) while one of them is on.

If you do not want this, let your devices [show the chats of a computer that is
on](web.md#on-your-other-computers), which nobody else can read, or run an [always-on Atrium](always-on.md) on a
server of your own.

## Using it

- **In the app**: Settings, Cloud and browser, **Atrium in the cloud**. Then choose it under **Which
  chats this app shows** and connect your networks.
- **On another device**: sign in to the same account. When your accounts are in the cloud, the app shows
  those chats by itself, and so does the browser. The app does not when networks are connected on that
  computer, when you chose This computer before, or when you have more than one always-on Atrium: choose
  it then under **Which chats this app shows**.
- **In the browser**: sign in. When none of your computers can be reached, the page offers it. It is
  also in Settings, Cloud and browser.

Networks with a sign-in page of their own, such as Instagram and Slack, need a window that only the
app can open: connect those from the app, or move them there.

**Locking it** makes the server forget the key. Your chats stay there, sealed, and nothing comes in
or goes out until you press **Unlock** on one of your devices. No device unlocks it by itself then.

**Turning it off** signs out of the networks and of Calendar by Infaris there and removes everything from the
server. It also forgets the sign-ins of your other calendars. Take back an app password or the access at
Microsoft yourself if you no longer need it. When you
sign it out under **Your computers**, or replace the key of your account, it stops and keeps the
chats for 30 days, so you can turn it on again. After that they are removed. Your computers follow by
themselves: they show the cloud again when you turned it on again, and their own chats when you turned
it off. Deleting your account turns it off as well. Backups of the server can keep the sealed copy for
some days longer.

### The chats of this computer beside it

Networks that are only connected on a computer, such as Snapchat, can show in one list with those of the
cloud or of another Atrium. Turn on **Also show the chats of this computer** in the More menu of the side
bar, or in Settings, Cloud and browser. It is on by itself when a computer starts to show the cloud. In
the browser the same switch is **Also show the chats of your computer**.

Nothing is copied to the cloud: the app asks both, and each network stays where it is connected. An
account that is connected on both shows once, the one of the cloud. In the side bar the networks of the
computer come below a line.

- They work while that computer is on. In the browser it also needs **Open this computer elsewhere**.
  Without the computer you see only the chats of the cloud.
- A person with accounts on both sides cannot be merged into one contact yet.
- Statistics count the chats of the cloud, or those of the computer when you ask for one of those.
- Rules and AI agents work with the chats of the cloud only, and a closed browser gets notifications
  only from there.

### Keys and settings

While the app shows the chats of the cloud, the keys you save for GIFs and the AI service go there and
not on the computer. They work on every device, also in a browser with your computers off.

- [Hands-free](hands-free.md#with-your-chats-in-the-cloud) in the browser uses the key of the AI service: what you say
  goes there to become text. Without a key [your computer](hands-free.md#without-an-ai-key) can do it. Its settings are kept in the cloud, encrypted like your messages.
- **No device gets a key back.** The cloud searches the GIFs and asks the AI service itself. So what
  you send to that service, also from a mail, passes through the server, which does not keep it.
- They are sealed there like your chats, and readable for the running server in the same way.
- The address of the AI service belongs to its key. It has to be an `https://` address on the internet.
  A model on your own computer or network stays with that computer.
- A key that is already on a computer stays there until you press **Use on all devices**.
- Turning the cloud off removes the keys with everything else.

An [always-on Atrium](always-on.md) of your own does the same. It keeps keys like the sign-ins of your
networks. Other settings travel with your Atrium account, sealed: see [what syncs](sync.md#what-syncs-and-what-does-not).

### Moving the accounts of a computer

Settings, Cloud and browser, **Move your accounts** takes the accounts of the desktop app to the cloud,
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
  stay on the computer. You can connect Signal there as well: it counts as one more linked device.
- Calendars move apart from the networks, in Settings, Accounts: see [calendar.md](calendar.md#in-the-cloud).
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

| Variable of the service                    |                                                                                            |
| ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `ATRIUM_CLOUD_SYNC`                        | Address of the sync server. Only its accounts are accepted. Required.                      |
| `ATRIUM_CLOUD_PAGES` | Other addresses on which people open the page of that sync server, separated by commas. Without them only the address in `ATRIUM_CLOUD_SYNC` can turn the cloud on or off in a browser. |
| `ATRIUM_CLOUD_MAX`                         | Most accounts (default 25). When it is full, nobody new can turn it on.                    |
| `ATRIUM_DATA`                              | The data folder.                                                                           |
| `ATRIUM_CREDENTIALS_KEY` | Only when an older version of the service had it: it opens the sign-ins that were sealed with it. Remove it when every account has started once. |
| `ATRIUM_MAX_FILE_MB`, `ATRIUM_MIN_FREE_MB` | Largest file that is kept, and the free space below which nothing is downloaded by itself. |
| `ATRIUM_MAX_MEDIA_MB`                      | Most that the photos and other files of one account take together. No limit by default.   |
| `GOMEMLIMIT`                               | Most memory aimed for by each account, such as `200MiB`. Not needed in a container with a memory limit: see below. |
| `PORT`                                     | Default 8080.                                                                              |

- Run exactly one instance, on a disk that stays, with room for the media of everybody.
- Every account is a process of its own. In a container with a memory limit the service divides that
  over `ATRIUM_CLOUD_MAX` accounts, so set that to what you really need. Count on 240 MB for each: with
  less an account gets slow, or is stopped when the memory is full. Measure it with a few real
  accounts before you raise the number.
- Set `ATRIUM_MAX_MEDIA_MB`, so one account cannot fill the disk of the others. A file that does not fit
  stays in its chat without being downloaded. The databases do not count for it.
- Use a kernel of Linux 5.19 or newer that has Landlock on, as most have (`cat /sys/kernel/security/lsm`), and a
  Docker that lets a container use it. That keeps the accounts out of the folders of each other. Without it the service
  still works, and says in its log at the start that they are not kept apart.
- Let the firewall of the machine refuse connections from the container to your own network and to
  `169.254.169.254`, where many hosts hand out the keys of a server. The service refuses those itself; the
  firewall also does when somebody took over a process. Leave the sync server and the DNS open if those are inside.
- You keep messages of the people who use it, and of the people they talk to. Sort out what privacy
  law asks of you before you offer it to others.
- A backup has everything in it that the server has, sealed, and keeps it after somebody turned it
  off. Backups from before the version that seals still have it as it was: remove those.
- `deploy/cloud/Dockerfile` makes a service without Signal, which needs a library that is built apart
  ([signal.md](signal.md)).
- `deploy/cloud/Dockerfile.upload` is for a server that cannot compile the program itself: `.github/workflows/cloud.yml`
  builds it, with Signal, and brings every beta that changes the core to the service of Infaris, in daytime.
- After every restart the accounts wait for one of their devices. Restart it when people are awake.
- At its first start this version seals the folders of an older one. That needs free space for a
  second copy of the largest database, and the account starts when it is done. When it is interrupted
  it goes on at the next start. A folder that nobody is signed in to cannot be sealed: the log says
  so, and it is removed 30 days after it stopped.
- When the service stops while an account is being turned off, or removes one that was signed out for 30
  days, it has no key to sign out of the networks. The device then stays in the list of the network
  until the person removes it there.
- Switch off swap on the machine: it can write the memory, with the keys, to a disk. The service itself turns off core dumps.

## How it is protected

- Every account has a random key for its folder. It is in the memory of the service, and the process
  of the account gets it through a pipe. On the disk it is only sealed, with a key that is made from
  the data key of the account (`<id>.key`). To unlock, a device sends that derived key and never the
  data key itself: it opens what the cloud keeps and nothing else of the account.
- The databases are encrypted with AES-256 in XTS mode, other files with
  XChaCha20-Poly1305. The names of files say nothing. What can still be seen on the disk: how many
  files there are, how large, and when they changed. A changed file is noticed, a changed page of a
  database is not always.
- While a file is fetched from a network or sent to one, it is on the disk as it is, in `media/tmp`.
  It is removed right after, and what a crash left behind at the next start.
- The service takes a few requests: how it is, on, off, lock, unlock, and a new key. The chats
  never go through it, and neither do accounts that move there; they use the sealed connection of [web.md](web.md#how-it-works).
- Every request is checked with the sync server. On and off also need the data key of the account, so
  a stolen session alone is not enough. Only turning it on sends that key. Turning it off sends a
  signed proof, which the service has checked by the sync server. A session for the cloud takes such
  a proof as well.
- Update the service before the apps: an older service does not know the proof or the lock, so newer
  apps cannot turn it off there. The new service still takes what older apps send.
- Turning it on from a browser is only possible within 15 minutes after signing in there. The session of the
  cloud reads what the account syncs, so somebody with what an open browser keeps must not get one.
- Every account has a process, a folder and a database of its own. On Linux the process can only
  open its own folder, and read what every program needs, such as certificates. It cannot start other
  programs, and gets no other settings of the service than it uses. On a kernel of Linux 6.12 or newer it cannot stop the
  processes of others either. They run as the same system user, so this does not stop somebody who
  takes over the server itself.
- The memory of the service and of each account is closed to other programs of the same user, and is not written
  to a core dump.
- An account only connects to addresses on the internet, not to the server itself or the network around
  it. That is checked for the address that a name leads to, at the moment of connecting. The sync server and a proxy that you set yourself are
  the exceptions.
- Only the page of the sync server may call it from a browser.

The code: `core/cmd/atriumd/cloud.go` and `sealed.go` (service), `core/internal/atrest` (what is stored),
`core/internal/confine` (what a process may do), `core/internal/egress` and `core/internal/bridges/guarded.go` (where it may connect to),
`core/internal/sync/cloud.go` (app),
`core/internal/move` (moving accounts, both sides) and
`app/src/renderer/src/web/account.ts` (browser).
