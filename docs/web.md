# Atrium in the browser

Sign in to your Atrium account in a browser and use your chats there: read, answer, search,
send files, labels, reminders and the rest of the inbox. Your mail is there too, once you allow it.

Your messages stay where they are, on your own computer. The browser does not get a copy from a
server. It talks to the Atrium app on your computer, through the [sync server](sync.md), over a
connection that is encrypted from the browser to the computer. So **that computer has to be on,
with Atrium running**.

## Turning it on

1. In the Atrium app on your computer, sign in under Settings, Account and sync.
2. Turn on **Open this computer elsewhere** under Settings, Cloud and browser. It is off until you do.
3. Open the address of your sync server in a browser and sign in to the same account.

With more than one computer switched on you choose which one to open. The same page of the
settings shows how many browsers are connected right now.

A browser stays signed in until you close the tab, or longer if you tick **Stay signed in**. It
is in the list of your computers in the app, where you can sign it out. That also ends its
connection. A closed tab stays in that list until you sign it out, there or in the browser.
Turning the switch off ends every connection at once.

The page fetches the newest messages of the 20 chats at the top of your list while it is open, so they
open at once. They are only in the memory of the page, and nobody sees that you read them until you
open the chat.

When all accounts of the computer you opened last moved [to the cloud](cloud.md#moving-the-accounts-of-a-computer)
or to an always-on Atrium, the page opens that one from then on. To see the old chats, choose the
computer again with **Use another computer** under Settings, Cloud and browser.

## The chat list right away

With **Stay signed in** the page opens with the list of last time, while it connects behind it. Turn
it off in that browser with **Show the chat list right away** in Settings, Cloud and browser.

- The browser then keeps a copy of your 100 newest chats: names, the last message of each, and your
  accounts and labels. Not the messages in the chats, no photos, no mail, no archived chats. Of a chat
  with disappearing messages the last message is left out.
- What you do before the connection is there, such as opening a chat, waits for it. Without a
  network the list stays and Atrium keeps trying. When your computer is not there the list goes away
  again and the page says so.
- The copy is encrypted with a key made from the one of your account. That key is in the same browser,
  so this does not stop somebody who can use the browser: they could see the list, also while your
  computer is off.
- It goes when you turn this off, sign out or choose another computer. After a week without use
  it is not shown any more and removed the next time the page opens. When
  you sign the browser out from another computer, it goes as soon as that browser opens Atrium with a
  connection; until then the list can show for a moment, and stays on that device.

## Mail

Mail is off in the browser until you turn on **Mail in the browser too** on the computer with your
mailboxes, in Settings, Cloud and browser. Whoever gets into a browser that is signed in could then
read your mail as well, with the links that reset passwords of other services. A browser cannot turn
the switch on, and turning **Open this computer elsewhere** off turns it off too.

- You read, answer, send, plan, snooze, search and tidy your mail like in the app, and let your AI service prepare answers when you ask. It stays on the
  computer; the browser gets what you open.
- A mail opens in a frame that runs none of its own scripts and has no access to the rest of the page.
  Pictures from the internet stay out until you click **Load images**.
- Of an Outlook or Gmail web mailbox you see the newest mail of its inbox. Its own page only opens in
  the app.
- When your chats are in the [cloud](cloud.md) or on an [always-on Atrium](always-on.md), your mail is
  still on your computer. The browser then connects to both. While no computer with mail is on, the
  Mail page says so and the chats go on.
- New mail shows while the page is open. The notifications below are for chats only.

## What your computer does for the browser

Ask your messages, help with writing, translations, GIFs and voice messages as text need a key or a
speech model that you set up in the app. The browser does not get those: it asks the computer, and
the app there does it with your settings. That needs the window of Atrium to be running on it, also
when it is hidden. With your chats in the cloud, voice messages as text need a computer that shows
the same chats.

PDF, Word, Excel and csv files open in the browser itself, without a service in between.

## What a browser cannot do

These only work in the app on the computer, and the computer refuses them when a browser asks:

- connecting, signing in to or removing networks, and importing accounts
- adding, removing and signing in to mailboxes, and the page of a web mailbox
- the keys of the AI service and GIF search, and the speech model
- AI agents, hands-free, backups and cleaning up files
- everything about the Atrium account itself: password, recovery key, other computers, deleting it

An account is made in the app, not here.

## Notifications

Settings, Notifications, **Notifications on this device** turns them on for the browser or phone
you are using, also while Atrium is not open in it. Sign in with **Stay signed in** first. On an
iPhone or iPad they only work from the home screen: Share, **Add to Home Screen**, and sign in there.

- The Atrium you are connected to sends them, so that one has to be on. With an always-on Atrium or
  Atrium in the cloud your computers can be off.
- Muted, archived and low priority chats stay quiet, as in the app. [Words and rules](../README.md)
  that always notify do so here too. What you read elsewhere within a few seconds does not come.
- **Do not disturb** in the app is about that computer. Use the one of your phone here.
- They go through the push service of the browser: Google, Apple, Mozilla or Microsoft. The text is
  sealed for your browser, so that service cannot read it. It does see that something came, when,
  how large it is and from which address. Without **Show message text** the text is not sent at all.
- Signing the browser out ends them. When you do that from another computer it can take five minutes.

The code: `core/internal/push`, `app/src/renderer/src/web/push.ts` and `sw.js`.

## On your other computers

The Atrium app on another computer can show the same accounts and chats too, over the same sealed
connection. Nothing is connected twice and the sync server cannot read any of it.

1. On the computer with your networks, turn on **Open this computer elsewhere**.
2. On the other one, sign in to the same account and go to Settings, Cloud and browser, **Which chats
   this app shows**. Choose the first computer.

What you read, send, pin or archive is then the same on both, because there is one Atrium that does
it. The first computer has to be on, with Atrium running. While it is off the other one shows no
chats. Choose **This computer** to go back. Networks are connected and removed on the computer
itself. Mail stays with each computer, and so does what AI agents may do: an agent works in the chats
that the app beside it shows ([ai-agents.md](ai-agents.md#with-atrium-in-the-cloud)).

## On a phone

It is the same interface as the desktop app, and both adapt to the width they get. On a phone, or
in a narrow window, you see one thing at a time: the list, one chat, or a page. The pages are
in a bar along the bottom, and the networks and labels in a row above the chats. The Back button or
gesture of the phone goes back a step inside Atrium. Enter starts a new line; the button sends.

- Hold a chat or message for its menu. It comes up from the bottom; pull it down to close it.
- Swipe a chat a little to the right for **Read** and **Pin**, or to the left for **Archive** and
  **More**. Swipe it further and it is marked as read or archived at once, without a button.
  Settings, Quick actions has other choices. Mail works the same way.
- **Mark all as read** is in the filter menu above the chats.
- Swipe a message to the right to answer it.

Put Atrium on your home screen to open it like an app, without the bars of the browser: **Share, Add
to Home Screen** in Safari, or **Install app** in the menu of Chrome. **Stay signed in** is ticked
there, because without it closing the app would sign you out.

An [always-on Atrium](always-on.md) on a server of your own, or
[Atrium in the cloud](cloud.md) where the sync server offers it, replaces the computer: then nothing
has to be on at home, and networks can be connected from the browser.

## Updates

The browser keeps the page itself, so that Atrium opens without waiting for the network. While it is
open it fetches the newest version from the sync server, and the next visit starts with that. A page
that stays open, such as on a home screen, looks for one every half hour and when you come back to it.
It then shows **Update now**. Settings, About says which version you have and has **Check for
updates**. The app on your computer updates by itself, apart from this page.

## How it works

```
browser  <== sealed ==>  sync server  <== sealed ==>  atriumd on your computer
```

- The computer keeps one WebSocket open to the server (`/v1/relay/host`). It never listens for
  connections from outside, so nothing has to be opened in a router or firewall.
- A signed-in browser opens `/v1/relay/client` and says in its first message who it is and which
  computer it wants. Its first sealed message follows right behind it. The server joins it to a
  WebSocket that the computer keeps ready for the next browser (`/v1/relay/spare`), and from then on
  only copies bytes between the two. When there is none ready, the server asks the computer for one
  (`/v1/relay/accept/{id}`). Older browsers first ask for a ticket that works once
  (`/v1/relay/ticket`); that still works, and so does an older app on the computer.
- A small script of its own (`app/src/renderer/src/web/start.ts`) connects to the computer of last
  time while the browser still loads the app.
- The two agree on fresh keys with X25519 for every connection. The exchange is confirmed with a
  key made from the data key of the account, which the server does not have. A server that puts
  itself in between fails that check. Messages are sealed with XChaCha20-Poly1305 and numbered, so
  they cannot be changed, repeated or reordered without the connection ending.
- Inside go requests and events of the [local API](api.md). Which routes a browser may use is a
  list in `core/internal/api/remote.go`; a route that is not in it is refused with
  `403 only_on_computer`. The routes for mail are in a list of their own, which only counts with the
  switch for mail on.
- `POST /v1/web/window/{call}` lets the window of the app do something for the browser. What it can
  ask is a short list in the same file.
- The HTML of a mail or document goes into `/frame`, a page of the sync server in a sandbox with a
  policy of its own (`core/internal/syncserver/webframe.go`). The browser fills it; the server does
  not see what is in it.
- The same service worker keeps the page, its scripts and the texts of your language in the cache of
  the browser (`atrium-app`). The build makes the list of those files. A new version only takes the
  place of the old one when all of its files are there.
- Photos and videos go through a service worker (`app/src/renderer/web-public/sw.js`) that asks
  the page for them, so they use the same sealed connection.

- Photos and files have places of their own in the connection, and little of them is on its way at
  once, so a message you send does not wait behind them. Lists go packed (deflate).
- An app that shows the chats of another Atrium has a second connection for photos, videos and files
  that are sent, with at most eight photos at once. The first one stays free for messages.
- When the connection breaks, what only reads is asked once more over a new one. So is a message you
  send: it has a number, so it cannot arrive twice.

The copy of the chat list is in `app/src/renderer/src/web/copy.ts`.

The code: `core/internal/webaccess` (computer), `core/internal/syncserver/relay.go` (server),
`core/internal/sync/crypt/channel.go` and `app/src/renderer/src/web` (browser).

## What you trust

The server cannot read what passes through. It does see that a browser and a computer of your
account are connected, when, from which addresses and how much they send. Lists are packed before they
are sealed, so the length of an answer also says a little about how much its text repeats itself.
Photos, files and small answers are not packed.

One thing is different from the app. **The page itself comes from the sync server.** Whoever runs
that server, or breaks into it, could serve a changed page that reads your password, your recovery
key or your chats while you use it. End-to-end encryption in a web page cannot prevent that. The
app does not load code from the server, so it does not have this weakness. Only sign in through a
server whose owner you trust, or use the app.

While you are signed in, the browser keeps the session and the key of your account in its storage:
for the tab, or until you sign out if you ticked **Stay signed in**. Anyone who can use that browser
profile can read your chats, and your mail when you allowed it. Do not sign in on a computer that is not yours.
Of your chats only [the list](#the-chat-list-right-away) is kept, and only with
**Stay signed in**.

## Running it on your own server

The sync server serves the page when `ATRIUM_SYNC_WEB` names the folder with the built app. The
image with both in it, from the root of the repository:

```sh
docker build -t atrium-sync .
```

Without Docker:

```sh
cd app && npm ci && npm run build:web     # makes app/out-web
cd ../core && go build -o atrium-sync ./cmd/atrium-sync
ATRIUM_SYNC_WEB=../app/out-web ./atrium-sync
```

The page has to be on the address of the server itself, over https (or on `localhost`): browsers
allow neither the encryption nor the service worker without it. A proxy in front has to let
WebSockets through. Caddy does so by itself; nginx needs the `Upgrade` and `Connection` headers and
a `proxy_read_timeout` above 60 seconds.
