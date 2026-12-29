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

To go to another computer later, use **Use another computer** under Settings, Cloud and browser in the
browser. When that one cannot be reached, the back button brings you to the one you came from.

A browser stays signed in until you close the tab, or longer if you tick **Stay signed in**. It
is in the list of your computers in the app, where you can sign it out. That also ends its
connection. A closed tab stays in that list until you sign it out, there or in the browser.
Turning the switch off ends every connection at once.

### Signing in

There are two ways:

- **With a passkey**: Face ID, a fingerprint, Windows Hello or a security key. No password, code or
  other computer is needed. It also works from the home screen of a phone.
- **With your account name and password**. An account that was made with a code by email has no
  password: choose **My account has no password**, and unlock with another computer or your recovery
  key. A server where no account has a password shows that form right away.

You make a passkey right after signing in, when the page asks for it, or in Settings, Account and sync, within
15 minutes of signing in. After that you have to sign out and in again first, so that
somebody who finds your browser open cannot leave a passkey of their own behind. Your phone may sync the passkey to your other devices, such as with
iCloud Keychain, and it works there too.

The device has to give a passkey that can open encrypted data (the PRF extension of WebAuthn), which
takes a recent system: iOS 18 or macOS 15 and later, and a recent Chrome or Edge. The page says so when it cannot.

Remove a passkey in Settings, Account and sync, here or in the app. It then opens nothing any more; you
can delete what is left of it in the settings of your device. Signing a browser out from another
computer also removes the passkey it last used, and a new recovery key removes all of them
([docs/sync.md](sync.md#how-it-is-protected)).

The desktop app has no passkeys to sign in with: they belong to a web address, and the app has none.
It does show them, you can remove them there, and it has a button that opens Atrium in the browser to make one.

With [two-step verification](sync.md#how-it-is-protected) on, the page also asks for a code of your authenticator
app after your password or recovery key. A passkey and another computer need no code. You turn it on and
off in the app on a computer; a browser only shows whether it is on. Whoever finds your browser open can then not turn it off.

### While it is open

The page fetches the newest messages of the 20 chats at the top of your list while it is open, so they
open at once. They are only in the memory of the page, and nobody sees that you read them until you
open the chat.

Your settings, such as **Read privately**, are the same as in the app: a change on one is there on the
other at once. Until the page has them, nobody hears that you read or type; a chat that you open in
that moment is marked as read right after.

When all accounts of the computer you opened last moved [to the cloud](cloud.md#moving-the-accounts-of-a-computer)
or to an always-on Atrium, the page opens that one from then on. To see the old chats, choose the
computer again with **Use another computer** under Settings, Cloud and browser.

## The chat list right away

With **Stay signed in** the page opens with the list of last time, while it connects behind it. Turn
it off in that browser with **Show the chat list right away** in Settings, Cloud and browser.

- The browser then keeps a copy of your 100 newest chats: names, the last message of each, and your
  accounts and labels. Not the messages in the chats, no photos, no mail, no archived chats. Of a chat
  with disappearing messages the last message is left out.
- Next to it is a picture of the list as it was drawn last time, as text and not as an image, which is
  on the screen before the app is read. It has nothing that is not in the copy, is encrypted in the
  same way and goes with it. With a passcode it is neither made nor shown. After an update of the page
  the logo shows once instead, because a picture only fits the version that made it.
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

A browser can ask for it: **Ask on your computer** on the Mail page. Atrium on that computer then shows
a question, with a notification when you are not in it. Only after **Allow** there does mail open in the
browser. The question stays for 10 minutes. After **Deny** no browser can ask again for 10 minutes. The
switch keeps working as well, and a computer with an older Atrium only has the switch.

- You read, answer, send, plan, snooze, search and tidy your mail like in the app, and let your AI service prepare answers when you ask. It stays on the
  computer; the browser gets what you open.
- A mail opens in a frame that runs none of its own scripts and has no access to the rest of the page.
  The one script in that frame is of Atrium and tells how high the mail is and that you pressed <kbd>Esc</kbd>
  in it, in the app too.
  Pictures from the internet load automatically, except in junk or when you turn off **Load pictures in mail**.
- An Outlook web mailbox opens with its inbox and folders, just as in the desktop app. On a small
  screen, use the folder button above the list. You can read, answer, write, snooze, move and archive
  without signing in to Microsoft on your phone. The desktop app has to be open to do this.
  - **Open in Outlook** opens the site in a new tab, where Microsoft may ask you to sign in separately.
    Only the desktop app can show the Outlook page you signed in to there. Its cookies stay on that computer.
  - Mail you write keeps its formatting and goes out with the signature that you see under it. Up to 10 files, 25 MB
    together, can go along, and a mail that you forward keeps its files. Nothing is sent when the page does
    not show every file, or addresses an answer to other people than you see.
  - A folder shows what Atrium has read of it, and its newest 100 conversations are read again when you open
    it. Trash and junk are only read when you open them, which takes a few seconds the first time. A search
    leaves them out.
- Of a Gmail web mailbox you only see the newest mail of its inbox. Its page only opens in the app.
- When your chats are in the [cloud](cloud.md) or on an [always-on Atrium](always-on.md), your mail is
  still on your computer. The browser then connects to both. While no computer with mail is on, the
  Mail page says so and the chats go on.
- New mail shows while the page is open. For a notification while it is closed, turn on **Also for new
  mail**, see [below](#notifications).

## Calendar

Your [calendars](calendar.md) are there too, without a switch of their own: you see them, make, change and
delete events, and choose what to show.

- **On a computer**, that computer has to be on. When your chats are in the cloud or on an always-on Atrium, the
  browser connects to the computer as well, as it does for mail. Connecting, signing in to and removing a
  calendar only works in the app.
- **[In the cloud](calendar.md#in-the-cloud)** or on an always-on Atrium they work while your computers are
  off, and you connect and remove calendars in the browser too. Only signing in to Calendar by Infaris and
  Microsoft needs the app: their page comes back to an address on the computer that asked, which a web page
  cannot receive. The calendar shows in the browser right after.

After you connect Microsoft Teams in the browser, Atrium says that you can connect its calendar in the app, and
does not offer it there, for the same reason.

The browser shows the calendars of the cloud when there are any, or when no computer with calendars can be
reached.

The [notification before an event](calendar.md#use-it) shows in Atrium while you are busy in it. For one while
Atrium is closed, turn on **Also before an event**, see [below](#notifications). Without that it only comes while
Atrium is open in the browser. The app on a computer gives them as long as it runs, also in the tray.

The requests come from your mail, so the browser has them once you allow mail there.

## The chats of your computer beside those of the cloud

With your chats in the [cloud](cloud.md#the-chats-of-this-computer-beside-it) or on an always-on Atrium,
turn on **Also show the chats of your computer** to see its networks, such as Snapchat, in the same list.
The browser uses the connection above for it, so that computer has to be on with **Open this computer
elsewhere**. Each browser has its own choice. Networks on the computer are connected, signed in to and
removed only at that computer, as always: a stolen browser cannot do that.

## What your computer does for the browser

Ask your messages, help with writing, translations, GIFs and voice messages as text need a key or a
speech model that you set up in the app. The browser does not get those: it asks the computer, and
the app there does it with your settings. That needs the window of Atrium to be running on it, also
when it is hidden. With your chats in the cloud, voice messages as text need a computer that shows
the same chats, or an AI key in the cloud.

A key that you [saved in the cloud](cloud.md#keys-and-settings) needs no computer: the cloud does it then.

PDF, Word, Excel and csv files open in the browser itself, without a service in between.
Atrium draws a PDF itself, the same as in the app: zoom with the buttons, a pinch or Ctrl and the wheel,
select text, tap a link, and type the password of a file that has one. **Print or search** opens it in the
reader of the browser, in the same place. An iPhone, iPad or Android phone has none that works inside a
page, so the button is not there; save the file for that. In the app the button opens the file in a window
of its own.

## Sharing a location

**Search** in **Share a location** works as in the app: the Atrium that has your chats looks the address up.
For **Use my location** the browser asks you whether Atrium may see it, and finds the place itself. The app
has no browser to do that, so it asks you with a question of its own and then uses Windows, macOS or, on Linux,
the Wi-Fi networks around you ([privacy](privacy.md#what-leaves-your-computer)).

## Split screen and more windows

As in the app you can have several pages at once, such as your mail and your chats:

- **Split screen** in **More** puts two to four pages beside each other. A right click on a page in the
  side bar, or the menu of a chat, has **Open beside**. Drag the border to change the widths. In a window
  that is too narrow the pages become tabs.
- **New window** in **More**, or **Open in own window** in the same menus, opens a page in another window,
  for example on a second screen. Allow pop-ups for Atrium when the browser asks.

Each page has a connection of its own, and the windows close when you sign out. The tab that you started
with gives the notifications. A phone or tablet has neither of these.

One thing differs from the app: there the windows are back when Atrium starts again. A browser does not
let a page open windows by itself, so here only the split screen comes back.

For the split screen the page may show itself in a frame (`frame-ancestors 'self'`). Other sites still
cannot.

## Shortcuts

The shortcuts are those of the app, with three others: a browser keeps <kbd>Ctrl</kbd> <kbd>N</kbd> for a
window of its own, so in a tab **New chat** and **New mail** are <kbd>Ctrl</kbd> <kbd>Shift</kbd>
<kbd>O</kbd> (<kbd>⌘</kbd> <kbd>⇧</kbd> <kbd>O</kbd> on a Mac). It keeps <kbd>Ctrl</kbd> <kbd>Shift</kbd>
<kbd>N</kbd> too, so in a tab **New window** has no shortcut, and <kbd>Ctrl</kbd> <kbd>T</kbd> for
a new tab, so there **Edit chat** is <kbd>Alt</kbd> <kbd>T</kbd>. Installed, Atrium has the keys of the app.
What you choose yourself in Settings goes first.

## Mail links

**Open mail links in Atrium** in Settings, Accounts lets a click on an email address on a web page open a
new mail here. The browser asks whether Atrium may. It needs a mailbox to write from and mail in
the browser turned on. Chrome, Edge and Firefox on a computer can do it, Safari and phones cannot. The
address stays in the browser: it is behind the `#`, which is not sent to the server.

## What a browser cannot do

These only work in the app on the computer, and the computer refuses them when a browser asks:

- connecting, signing in to or removing networks, and importing accounts. The PIN for old encrypted
  Messenger messages and the robot check of Signal are such a sign-in too
- adding, removing and signing in to mailboxes, and the page of a web mailbox
- connecting, removing and signing in to calendars on a computer, and the list of mailboxes in Calendar by
  Infaris. The passwords and keys of those accounts stay on the computer. For calendars in the cloud only
  signing in to Calendar by Infaris and Microsoft needs the app
- the keys of the AI service and GIF search, unless your chats are in the cloud, and the speech model
- choosing a model on the computer or Claude Code for AI help. Those programs run on that computer, so you
  choose them there. The browser then uses them through the app, also for **Suggest the rest of your
  message**, which you turn on in each browser by itself. In a browser with chats from the cloud, the cloud
  does the AI help with the key that is kept there. Without a key there, your computer does it, also for
  [hands-free](hands-free.md#without-an-ai-key)
- AI agents, backups and cleaning up files. Whether agents may send agent messages is one of
  those settings, because it is about the agents on that computer. Hiding agent messages in a chat works here
- keeping view-once and disappearing messages, and showing who typed but sent nothing, unless your chats
  are in the cloud or on an always-on Atrium: you see here whether they are on
- [hands-free](hands-free.md#with-your-chats-in-the-cloud), unless your chats are in the cloud or on an always-on
  Atrium. On a computer it also reads mail and starts agents, so a browser that is signed in could otherwise do
  that too. With the cloud it is about the chats there, without mail, agents, the page for a phone and its
  notifications. A page has no speech model of its own, but can use the
  one of your computer while that is on. It has no shortcut from other apps, and may only use the
  microphone and the voice after you touched it, so it does not start by itself
- searching all mail on the computer, and how the pages of web mailboxes stay awake
- letting an agent of [T3 Code](t3code.md) work: writing to it, allowing something, starting or stopping it.
  An agent runs commands on that computer, so a browser that is signed in could otherwise do so too. You
  can read it, and steer it here when your chats are in the cloud or on an always-on Atrium
- everything about the Atrium account itself: password, recovery key, other computers, deleting it

An account is made in the app, not here.

These need the program itself, so a web page does not have them: the tray, opening at login, the proxy, a
shortcut that works from every app, staying out of screenshots, sending to T3 Code and opening it, connecting the T3 Code of the
computer you are at with one click, and locking together
with the computer. A document opens in the page, not in a window of its own: it stays in the sandbox
that keeps it away from your chats.

You can share a screen, a window or a tab in a call. The browser itself asks which one, every time, and shows
that you are sharing. The browsers of phones have no way to share a screen, so the button is not there.

The browser also decides how long it remembers that Atrium may use your microphone and camera. The
desktop app does not ask; only macOS does, the first time and possibly again after an update, because Atrium
has no certificate of Apple yet. With your chats in the [cloud](cloud.md) it is the same page, so what you allow there
stays allowed when you go from your computer to the cloud. When a browser asks again in a later call, Atrium says so
once. To allow it for good:

- **Chrome and Edge**: choose **Allow while visiting the site**, not **Allow this time**.
- **Firefox**: tick **Remember this decision** in the question.
- **Safari on a Mac**: **Safari, Settings for** this website, and set Camera and Microphone to **Allow**.
- **Safari on an iPhone or iPad**: open the settings of the website from the page menu in the address bar,
  and set Camera and Microphone to **Allow**. Atrium on the home screen has no such setting, so iOS can ask
  again there.

## Notifications

Settings, Notifications, **Notifications on this device** turns them on for the browser or phone
you are using, also while Atrium is not open in it. Sign in with **Stay signed in** first. On an
iPhone or iPad they only work from the home screen: Share, **Add to Home Screen**, and sign in there.

- The Atrium you are connected to sends them, so that one has to be on. With an always-on Atrium or
  Atrium in the cloud your computers can be off.
- Muted, archived and low priority chats stay quiet, as in the app. [Words and rules](../README.md)
  that always notify do so here too. What you read elsewhere within a few seconds does not come.
- While you are busy in Atrium you see new messages and mail in Atrium itself, in the corner at the top, and not as a
  notification of the browser or phone as well. A mail has the photo or logo of its sender there, as in the list of mail. The corner of that picture
  shows where it came in: the logo of the network, with your own photo beside it when you have more accounts there, or the
  logo of the mailbox when you have more than one. A chat that is open shows nothing extra. The app on a computer does the same.
  You are busy in it while the mouse is on its window, or while you type in it. With the mouse on another screen, or after two minutes
  without touching anything, you get the normal notification. The page tells your Atrium what it showed, so that one sends nothing to
  this browser; that also works for Atrium in the cloud, once it has this version. A browser cannot see the mouse on its own tabs and
  address bar: there it counts as elsewhere, while the app knows its whole window.
- Each message has its own notification, also when more come in one chat. In a group it starts with who wrote. The title also names
  the network, and the account when you have more on that network, such as “Sanne · WhatsApp · Work”. A phone or computer
  can still put those of Atrium in one group by itself. A sticker, photo or voice message is called what it is.
- The picture is the profile photo with the logo of the network. An iPhone or iPad always shows the icon
  of Atrium there: Safari does not let a web app choose another one.
- A photo or sticker that somebody sends is in the notification: hold it, or pull it open, to see it large. This
  works in Chrome, Edge and Samsung Internet on Android and on a computer. Safari, so every iPhone and
  iPad, and Firefox cannot show a photo there. In the app on a computer it is there on Windows and macOS, not on Linux.
- A push message takes no more than 4 KB, so the photo goes another way. Your Atrium makes it smaller, seals it with a new
  key and leaves it on the sync server; the key is only in the sealed push message. The server keeps it
  in memory for at most 12 hours, never on its disk, and cannot open it. View-once photos never go there,
  and without **Show message text** none do. An older sync server does not have this: then there is no photo.
- When you read a chat, here, in the app or on your phone, all its notifications go away within a few seconds, also
  when Atrium is closed there. Safari and Firefox do not allow that while Atrium is closed: there they go away when
  you open Atrium.
- Notifications of mail go away in the same way, once you read, move or delete that mail here, in the app or in another
  mail program. One about more mails goes when none of them is unread any more. Your Atrium has to know that the mail was read:
  for a web mailbox that is when its page tells.
- **Also for new mail** tells of mail in every mailbox that has its notifications on, also a web
  mailbox. The computer with your mail sends these, so it has to be on with Atrium open. When your chats are in
  the cloud or on an always-on Atrium, that one sends the notifications and there are none for mail.
- **Also before an event** tells of what begins in the calendars that you see, as long before as you chose in the
  calendar. A change of that time counts here once Atrium was open in this browser. It is there when the Atrium
  that you are connected to has the calendars: the cloud, an always-on Atrium, or your computer while it is on. With
  your chats in the cloud and your calendars still on a computer, [move them](calendar.md#in-the-cloud) first.
  Android and computers have a button to join the meeting; Safari has no buttons. Leave it off when the calendar
  of your phone tells you already, or you hear everything twice.
- **Do not disturb** in the app is about that computer. Use the one of your phone here.
- The sound you choose in Settings plays while Atrium is open. A notification that comes in while it is closed has the
  sound of the browser or phone: a website cannot choose that one.
- **Add your own sound** keeps the file in this browser only, as the app keeps it on that computer. Signing out removes
  it. Without **Stay signed in** it is also gone after you close or reload the tab, and you hear Soft.
- They go through the push service of the browser: Google, Apple, Mozilla or Microsoft. The text is
  sealed for your browser, and so is the profile photo, so that service cannot read it. It does see that something came, when,
  how large it is and from which address. Without **Show message text** the text is not sent at all.
- Turning off **Open this computer elsewhere** ends them for every browser, and without mail in the browser there
  are none for mail. Turn them on again in the browser when you want them back.
- With a [passcode](privacy.md#on-your-screen) on this browser a notification does not say who wrote or
  what, also while Atrium is closed.
- Signing the browser out ends them. When you do that from another computer it can take five minutes.

The code: `core/internal/push`, `app/src/renderer/src/web/push.ts` and `sw.js`.

## Sharing to Atrium

Share a screenshot, photo or file from another app and choose a chat. It opens there in the message
field; you send it yourself.

- **Android** with Chrome, and **Windows** with Edge: install Atrium from the menu of the browser. It
  is then in the share menu. What you share stays in the browser until you choose a chat, for at
  most an hour.
- **iPhone and iPad**: Apple does not let web apps in the share menu, but a shortcut can be in it.
  Settings, System, **Share to Atrium** has the steps: a shortcut in the share sheet that copies what
  you share and opens `https://<your address>/#paste`. That opens in Safari, which has a sign-in of
  its own, so sign in there once with **Stay signed in**. Then it is Share, Atrium, Paste, and the chat.

The desktop app does not need the browser: it is in the share menu of a Mac (turn it on once in
System Settings, Login Items & Extensions, Sharing), under **Send to** on Windows after installing
with the .exe, and under **Open with** on Linux. The Share button of Windows itself only takes
programs from a signed package, which Atrium is not yet; the version of Edge is there.

The code: `sw.js`, `app/src/renderer/src/web/shared.ts`, `app/src/main/shared.ts` and
`app/build/mac-share`.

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
in a bar along the bottom. Tap **Inbox** above the chats to pick a network or label, and the button beside
the name of a merged chat to see one of its accounts. Search and video calls are in the **…** menu; while you search, the chat stays on the screen, with arrows between the matches and a calendar to go to a date below it. The Back button or
gesture of the phone goes back a step inside Atrium. Enter starts a new line; the button sends.

- Hold a chat or message for its menu. It comes up from the bottom; pull it down to close it.
- Dialogs, such as an event in the calendar, come from the bottom too. Pull one down by the bar or the
  heading at its top to close it.
- Swipe a chat a little to the right for **Read** and **Pin**, or to the left for **Archive** and
  **More**. Swipe it further and it is marked as read or archived at once, without a button.
  Settings, Quick actions has other choices. Mail works the same way.
- **Mark all as read** is in the filter menu above the chats.
- Above an open mail are Reply, Archive and Trash. The rest, such as Forward, the star, Snooze and moving to a
  folder, is in the **…** menu there.
- Swipe a message to the right to answer it.
- The phone gives a small tick when something changes under your finger: a swipe that goes far enough, a chat
  or message that you hold, a message that you send, a reaction, a vote, a switch, another tab or filter,
  a message that you select, and picking up or ending a call. What did not work gives two on Android. Opening a chat or a
  menu does nothing. In mail and the calendar it ticks for what changes a mail or an event, for an answer to
  an invitation, and when your finger pulls the calendar to other days. Turn it off under Settings,
  Actions and shortcuts, **Haptic feedback**. An iPhone with
  iOS 26.5 or newer only ticks when you tap a button or switch: Safari does not let a web app do it for a
  swipe or a hold. An iPad and most computers have nothing that ticks, so the setting is not there, nor in
  the desktop app.
- The **+** next to the message field shows what you can send, in the place of the keyboard. It is a
  keyboard button then, which brings the keyboard back. The button in the message field does the same
  for GIFs and stickers. Pull the bar on top of those up, or tap it, to see more of them; pull it down
  to make them smaller again and then to close them. Hold your finger on a GIF to add it to your favourites, or take it away. The
  GIFs you sent last and your favourites stay on that phone, until you sign out. So do the groups of
  GIFs, such as Trending, as they were the last time; what you search for is not kept.

Put Atrium on your home screen to open it like an app, without the bars of the browser: **Share, Add
to Home Screen** in Safari, or **Install app** in the menu of Chrome. **Stay signed in** is ticked
there, because without it closing the app would sign you out.

The start screen, which the phone shows before Atrium itself is there, has the colour of your theme:

- **Android** and computers take it over by themselves when you change the theme. On Android that can
  take a day or more, because Chrome decides when it updates the app.
- An **iPhone or iPad** keeps the one of the moment you added Atrium, in the light or dark of Safari
  then. Did you add it earlier or choose another theme? Remove it from the home screen and add it
  again; you then sign in again.

The icon that you choose in **Settings, Appearance, App icon** shows on the tab of the browser. The icon
on a home screen, or of an Atrium that the browser installed as an app, stays the original: the browser
takes that one from the server when you add it, and the server does not know what you chose. In the
desktop app the icon changes in the taskbar, next to the clock and on the shortcuts (Windows and Linux),
or in the Dock while Atrium is open (macOS).

An [always-on Atrium](always-on.md) on a server of your own, or
[Atrium in the cloud](cloud.md) where the sync server offers it, replaces the computer: then nothing
has to be on at home, and networks can be connected from the browser.

## Updates

The browser keeps the page itself, so that Atrium opens without waiting for the network. While it is
open it fetches the newest version from the sync server, and the next visit starts with that. A page
that stays open, such as on a home screen, looks for one every half hour and when you come back to it.
It then shows **Update now**, and starts again with it by itself once nobody touched the page for
five minutes, unless you are in the middle of something such as a call or a file that is not sent. In
a browser only the page itself counts: unlike the app, it cannot see whether you use the computer.

Settings, About says which version you have, has **Check for updates**, and shows what is new in every version and who made it, as in the app. The app on your computer updates by itself, apart from this page.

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
- Two small scripts of their own run before the app. `app/src/renderer/src/web/look-first.ts` sets the
  theme and colours of last time before anything is drawn. `app/src/renderer/src/web/start.ts` shows
  the picture of the chat list, and connects to the computer of last time while the browser still
  loads the app. The desktop app needs neither: its files are on the computer and its window only
  opens when there is something to show.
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
- `POST /v1/web/mail/ask` only puts the question for mail on the screen of the computer. The answer goes
  through `PUT /v1/sync/options`, which no browser may use.
- The HTML of a mail or document goes into `/frame`, a page of the sync server in a sandbox with a
  policy of its own (`core/internal/syncserver/webframe.go`). The browser fills it; the server does
  not see what is in it.
- The same service worker keeps the page, its scripts and the texts of your language in the cache of
  the browser (`atrium-app`). The build makes the list of those files. A new version only takes the
  place of the old one when all of its files are there.
- Photos and videos go through a service worker (`app/src/renderer/web-public/sw.js`) that asks
  the page for them, so they use the same sealed connection.
- The first page of a PDF in a chat is drawn by the browser itself, once: your computer keeps the
  picture for the next time. The browser reads at most 8 MB of the file for it and the app 64 MB,
  because here every part comes over the connection. A PDF that needs more shows only its name.

- Photos and files have places of their own in the connection, and little of them is on its way at
  once, so a message you send does not wait behind them. Lists go packed (deflate).
  When both sides support it, a JSON answer that fits in one piece travels with its headers in
  one message. Older versions and larger answers keep using separate messages.
- An app that shows the chats of another Atrium has a second connection for photos, videos and files
  that are sent, with at most eight photos at once. The first one stays free for messages.
- When the connection breaks, what only reads is asked once more over a new one. So is a message you
  send: it has a number, so it cannot arrive twice.

The copy of the chat list is in `app/src/renderer/src/web/copy.ts`, its picture in `picture.ts` next to
it.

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

The server signs a browser out after 30 days without use, and after 180 days in any case. It also
refuses what a browser never has to do: change the password or the recovery key, approve or sign out
devices, and delete the account. That goes for every session that was
made in a browser, so one that is stolen cannot take over the account. Do those things in the app.
Turning on [Atrium in the cloud](cloud.md) is only possible within 15 minutes after you signed in there: otherwise
sign out and in again, or do it in the app. Turning it off and locking it always work.
When you sign out while the server cannot be reached, the page says so: remove the browser from the
list of devices on your computer then.

Of your chats only [the list](#the-chat-list-right-away) is kept, and only with
**Stay signed in**.

## The page before you sign in

Whoever opens the address without being signed in first sees what Atrium is, with **Sign in** at the
top. `https://<your address>/#sign-in` goes straight to signing in. So does the icon on a home
screen, a link that was meant for the app, and a browser that was just signed out. Who is signed in
never sees or loads this page. It only uses files of the server itself, and has links to Atrium on
GitHub. The desktop app does not have it: that opens without signing in.

## Search engines

The sync server asks search engines to leave out everything it has: the page about Atrium, the page
to sign in, its files and the API. Whoever knows the address can open the page, but a server of your own does not have to be one
search away for people who try passwords. There is no `robots.txt`, on purpose: an address that a
search engine may not read can still end up in its list. A link to your server in a chat can show the
name Atrium with one line about it, the same for every server.

One address can be an exception: `ATRIUM_SYNC_PUBLIC=https://atrium.example.org`. Search engines may then
list the page about Atrium on that address, and only that page. It gets a title, a description, a picture
for links and its text for who has no scripts, and the address has a `robots.txt` and a `sitemap.xml`.
The files, the API and every other address of the same server still ask to be left out. Infaris uses it for
`https://atrium.infaris.app`. Leave it empty for a server of your own, unless you want strangers to find it.

## More than one address

The page of Infaris is on `https://atrium.infaris.app` and on `https://atrium-sync.infaris.app`. It is
the same server with the same accounts. The app keeps using the second one to sync.

A browser keeps what it knows for each address apart: you sign in once on each, and a passkey only
works on the address where you made it. On another address, sign in another way first and make a
passkey there.

With a server of your own, name the other addresses in `ATRIUM_CLOUD_PAGES` of
[Atrium in the cloud](cloud.md#running-it) if you run that too, and in the allowed origins of the
service people sign in with.

### Moving to another address

When the server names an old and a new address (`ATRIUM_SYNC_MOVED`), the old one shows **Atrium has a
new address**. One click on **Move now** takes this browser along: the sign-in, the settings, the
passcode of the lock and what you were writing. After that the old address keeps nothing in this
browser and brings you to the new one by itself. It keeps working for everybody else, and for the
apps, which sync with it.

What a browser ties to an address cannot go along:

- **Notifications**: the new address asks once whether they may be on again.
- **Passkeys**: the new address offers to make one when you signed in less than about a quarter of an
  hour before. Otherwise sign out later and choose **My passkey is from the old address**: sign in there, move, and
  make the new one.
- **Face ID, a fingerprint or Windows Hello for the lock**: the passcode still works. Turn the other
  on again in Settings, Privacy.
- **An icon on the home screen** opens its own address, so Atrium does not offer it there. Open the new
  address and add the icon again.
- **Files in a mail you are writing**: send the mail or save it as a draft first. Atrium says so.

If you are signed in on the new address already, that stays, and the old one keeps what it has.

The two pages hand it over through the part of the address after the `#`, which a browser does not send
to a server. It is encrypted for a key that only the tab on the new address has and that is used once,
so what stays in the history opens nothing. A link from somebody else cannot start this.

The desktop app has none of this: it has no address in a browser.

## Running it on your own server

The sync server serves the page when `ATRIUM_SYNC_WEB` names the folder with the built app. The
image with both in it, from the root of the repository:

```sh
docker build -t atrium-sync .
```

The build reads the history of Atrium on GitHub for **What’s new** in Settings, About. When you
build an older version, add `--build-arg ATRIUM_COMMIT=v0.3.0-beta.124` with its tag or commit.
Without a connection to GitHub the page only links to the list there.

Without Docker:

```sh
node scripts/changelog.mjs json next > changes.json && mv changes.json app/src/renderer/src/changelog.json
cd app && npm ci && npm run build:web     # makes app/out-web
cd ../core && go build -o atrium-sync ./cmd/atrium-sync
ATRIUM_SYNC_WEB=../app/out-web ./atrium-sync
```

The page has to be on the address of the server itself, over https (or on `localhost`): browsers
allow neither the encryption nor the service worker without it. A proxy in front has to let
WebSockets through. Caddy does so by itself; nginx needs the `Upgrade` and `Connection` headers and
a `proxy_read_timeout` above 60 seconds.

### A new page without a restart

Every restart of the server cuts the connection between browsers and computers for a moment. Most
changes are in the page only, so the server can take a new page while it runs. This is off, unless you
set both of these:

- `ATRIUM_SYNC_PAGE`: the https address of a site with only the newest page.
- `ATRIUM_SYNC_PAGE_KEYS`: the public key that this page has to be signed with.

The page keeps the address of the server, so everybody stays signed in. The server looks every minute.
It only takes a page that

- has a signature of your key: whoever can change the site, but does not have the key, cannot give
  anybody another page;
- was made with the code of exactly this server (`scripts/server-id.mjs`), so that the two always belong
  together. After a change to the server itself, build and start the new image first;
- is newer than every page before it, so that nobody can bring back an old one.

Otherwise the server stays with the page it has. It keeps the last one in `page` in its data folder for
the next start, about 10 MB, and the files of the page before it in memory for who still has that open.
Without either it shows the page of `ATRIUM_SYNC_WEB`. For the desktop app nothing changes: it has its
own copy of the app and [updates by itself](releases.md).

To make the files, from the root of the repository:

```sh
node scripts/page.mjs key ~/atrium-page.key   # once: the secret key, and the public one for the server
cd app && npm ci && npm run build:web && cd out-web && zip -q -r ../out-page.zip . && cd ../..
PAGE_SIGNING_KEY="$(cat ~/atrium-page.key)" \
  node scripts/page.mjs make app/out-page.zip app/out-page "$(git rev-list --count HEAD)"
```

Put the content of `app/out-page` on the site. Only the image of the `Dockerfile` in the root of the
repository knows its own code; a server that you build in another way does not look for pages.
