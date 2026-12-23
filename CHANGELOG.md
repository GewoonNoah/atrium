# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Point at a reaction, or at the faces of who has read your message, and a card shows names, photos and times. The full list can be searched and stays fast in groups with thousands of people, and message info tells how many of the group have read it.
- The viewer shows files too: PDF, Word, Excel, csv, text and sound open where photos do, with arrows to the next one, and you can still open a document in a window of its own. Photos can be turned, pinched and seen at their actual size, show a small version while they load, and one that is not here yet is fetched when you get to it.
- Voice messages as text: download the speech model once in Settings, Extras, and new voice messages show what is said under the player. It happens on your own computer, in 25 European languages, and search finds the words. Older ones have a button. Without the model the button uses your AI service, as before, and that text is now kept too.
- All your chats, not only the newest: Instagram stopped after 15 chats, LinkedIn after 10, X after 20 and Google Messages after 25, until somebody wrote. Atrium now goes on through the older ones by itself, also for Instagram and LinkedIn accounts you added earlier. WhatsApp groups that were quiet for a while are added too, and a WhatsApp account that you link from now on asks your phone for a year of messages instead of three months.
- A notification when someone reacts to your message. Turn it off in Settings, Notifications.
- Sign-in codes can go to your clipboard by themselves, ready to paste. Off until you turn it on in Settings, Notifications.
- Voice messages that follow each other play one after another. Turn it off in Settings, Quick actions, where you can also mark a chat as read when you archive it.
- Microsoft 365 and Outlook.com mailboxes in Atrium itself: sign in once in your own browser, where your password manager and passkeys work, and read, search and send like with Gmail, also offline and on Linux. No password in Atrium, and shared mailboxes open with the account that has access. Organisations that do not allow it can still use the web page. Not yet tested with a real account ([docs/mail.md](docs/mail.md)).
- Channels have a list of their own, with a button in the side bar, instead of standing between your chats. Atrium now gets all WhatsApp channels you follow with their last posts, not only those that post while it is open. They do not notify you, unless you put them among your chats in Settings, Notifications.
- Archived chats have a button in the side bar.
- The folders of a web mailbox next to it in Mail, with how many are unread and the folders inside folders. Pressing one opens it in the page of the mailbox. Atrium reads them from the page and shows them again while the page sleeps.
- Hands-free: hear new messages and read, answer, send, edit, delete, forward and react by voice, in Dutch and English. At your computer with Ctrl or Cmd+Shift+Space, and on the way through Siri on AirPods, Apple Watch and iPhone or a page for Android. Say "send this to T3 Code" to give a message to a coding agent, answer its questions, hear when it is done and send its answer back. Off by default ([docs/hands-free.md](docs/hands-free.md)). Not yet tested on real phones and watches.
- Hands-free can start by itself on your phone when a message comes in: you hear who wrote and answer at once, without touching it. It uses an automation of Shortcuts on an iPhone with iOS 27, or MacroDroid on Android, and stays silent about what you read or heard already ([docs/hands-free.md](docs/hands-free.md#start-by-itself-at-a-new-message)). Not yet tested on real phones.
- Keep an inbox out of All chats: right-click its logo, or untick it in the filter menu. A click on the logo still shows its chats.
- Sign in to a web mailbox with 1Password: a key button in the bar of the mailbox types the right login on the Microsoft or Google page, step by step (address, password, code). It asks the 1Password app for permission each time, checks that the login belongs to the page, and keeps no password. Needs the command line tool of 1Password with “Integrate with the 1Password CLI” turned on.
- Quick actions on a message: point at it for your own reactions and buttons, double click beside it to reply, or swipe it sideways with two fingers on a trackpad. One key does it too: R replies, 1 to 8 react, C copies, F forwards, B bookmarks, and more.
- Quick actions on a chat in the inbox: buttons when you point at it, and swipe it to archive it or mark it as read.
- Settings, Quick actions: choose your reactions, the buttons, and what a double click, the middle mouse button, a click on a reaction and a swipe do.
- More shortcuts: Alt with the arrow keys opens the next or previous chat, Alt+1 to Alt+4 switch between the filters, Ctrl with the arrow keys picks the message you answer, Ctrl+Z takes back the last action, and Ctrl+\ hides the inbox. Press ? for all of them.
- Buttons for bold, italic, strikethrough and code when you select text in the message field. In Settings, Writing you can also send with Ctrl+Enter, turn smileys into emoji and switch off the spelling check.
- Messages with only emoji are large, and previews of links can be switched off, in Settings, Appearance.
- Mail, next to your chats: Gmail and any IMAP mailbox with one inbox for all of them, and Outlook on the web, outlook.com, Gmail on the web or your own Exchange web mail in a page of its own per mailbox, each with its own sign-in. The web pages need no app registration with your organisation ([docs/mail.md](docs/mail.md)).
- More with mail: a start page for today, send later with an outbox, snooze, a reminder when nobody answers, newsletters with unsubscribe, rules with a preview and undo, all files on one page, signatures and templates, sign-in codes to copy, blocked trackers and warnings, and a panel with everything from the sender, also their chats. With your own AI service also summaries, translations and help with writing ([docs/mail.md](docs/mail.md)).
- Mail does more with what is in it: PDF, Word, Excel, csv and text files open in Atrium, an invitation shows as a card that you answer with yes, maybe or no and put in your calendar, and a mail, a selection or a file goes to a chat, or a chat message to a mail. Gmail and IMAP only ([docs/mail.md](docs/mail.md)).
- New mail in web mailboxes is in All inboxes, Today, search and notifications too, with who wrote and what about. A click opens it in its own page, and you can archive, trash and mark it from the list.
- AI agents work with all mail in every mailbox, also Outlook and Gmail on the web: list and search the archive, sent mail, drafts, junk and trash, read what they find there, and prepare an answer, to the sender or to everybody, that waits with the drafts for you to check and send. When a search in all mailboxes misses one, the agent is told which and why.
- AI agents and the new command `atriumd mail` can manage mailboxes, and read, sort and send mail as far as you allow: nothing, read, ask me before sending, or everything. It is off until you choose.
- Atrium in the browser: sign in on the address of your sync server and use your chats there, through your own computer and encrypted all the way. Off until you turn it on in Settings, Account and sync ([docs/web.md](docs/web.md)).
- Atrium in the cloud: when your sync server offers it, your chats keep working while all your computers are off. Turn it on in Settings, Account and sync, or in the browser when no computer can be reached. Your messages are then stored on that server, where its owner can read them; turning it off removes them ([docs/cloud.md](docs/cloud.md)).
- An always-on Atrium for a server of your own: networks are connected there once, also from the browser, and every computer and browser shows the same accounts and chats ([docs/always-on.md](docs/always-on.md)).
- Room for small screens, in the browser and in the desktop app alike: one thing at a time, networks in a bar along the bottom, a Back button that works, and buttons and menus made for fingers. The window of the desktop app can be made as narrow as a phone.
- Copy image and Save image, in the menu of a photo or sticker. The full-window viewer can copy a photo too.
- Select several chats and mark them as read, mute or archive them at once: Ctrl or Cmd click, Shift click for a range, X, or Select in the menu of a chat. Esc ends the selection.
- Hold Ctrl or Cmd to see which number opens which of the first nine chats.
- Drop files on a chat in the inbox: it opens with the files in the message field. Nothing is sent until you do.
- Long messages are folded, with Show more for the rest. A search hit opens them by itself.
- Chats you have read are quieter in the inbox, and the message field has its text on top and its buttons below. Compact keeps it on one line.
- Esc closes the open chat, also from the message field. What you typed stays as a draft.
- Microsoft Teams: sign in on the Microsoft page or with a code in your browser, for work, school and personal accounts. Direct, group and meeting chats come in, and channels start under Low priority. No calls or meetings. Not yet tested with a real account.
- Settings are easier to find: the menu is grouped and has icons, every page says what is on it, and the search (Ctrl+F) also finds shortcuts, puts the best match first and works with the arrow keys.
- What's new: every beta and release lists what changed in it, on GitHub and in Settings, About. The app has the list with it, so it works offline.
- Snapchat: sign in on the website, then read, send, answer and delete text messages, react, and see the photos, videos and voice messages in a chat. Atrium runs the official Snapchat for Web in the background for it. A Snap shows as a card and is never opened ([docs/faq.md](docs/faq.md#how-does-snapchat-work)). Not yet tested with a real account.
- Status updates have their own page, with a full-window viewer, instead of a chat in the inbox. Looking at one tells nobody.
- Read privately by default: one switch in Settings, Privacy hides that you read and type in every chat, also new ones. You can still choose differently for one chat.
- Lines beside a chat that jump to where the conversation picked up again, with a preview of what was said.
- When a message was read and by whom, the time between sending and editing, and how far your last message got in the inbox.
- An Infaris look in Settings, Appearance: warm graphite or paper, one red and straight corners.
- Atrium stickers: a pack of sixteen of our own, in the sticker tab next to the ones people sent you.
- Polls, locations, stickers and voice messages work on every network. Where a network lacks one, a poll goes as a numbered list, a location as a map link, and a sticker or voice message as an ordinary picture or audio file.
- A Zinc look in Settings, Appearance, in the manner of T3 Code: black or near-white, neutral greys, one blue, a two-line message field and your own messages in grey.
- With several accounts on one network, the side bar shows your profile photo on each of them. A letter stays where there is no photo, or everywhere when you turn it off in Settings, Appearance, Photos of your accounts.
- Network logos can be quiet: one colour, without a coloured tile. They are in their own colours unless you pick Quiet in Settings, Appearance, Logo colours.
- Desktop app (Electron, React) and local core `atriumd` (Go, SQLite) with built-in connectors for WhatsApp, Telegram, Instagram, Messenger, Slack, LinkedIn, Google Messages, X and Bluesky. Not yet tested with real accounts on every network.
- Unified inbox, merged contacts, search, labels, snooze, reminders, scheduled send, polls, location and chat export.
- Documented local API ([docs/api.md](docs/api.md)).
- Bring all accounts over from Beeper or another app: one list, then the sign-ins one after another ([docs/switching.md](docs/switching.md)).
- AI agents such as Claude Code and Codex can work in Atrium after you turn it on in Settings, Accounts: read and search chats, send, edit and delete messages, react, schedule, manage groups, labels, reminders, contacts, accounts and settings. You choose what they may do: accounts only, read, ask you first, or everything. You always sign in yourself ([docs/ai-agents.md](docs/ai-agents.md)).
- Every agent tool is also a command: `atriumd cli help`.
- Updating from inside the app: the Windows installer version, the Mac app and the Linux AppImage download a new version by themselves and install it with "Restart to update" or when you quit. The .msi, portable and .deb versions say that a version is available and open the download. Turn it off in Settings, About.
- "Get betas" in Settings, About. It is on when you installed a beta and stays on after an update to a stable version; turn it off to get stable versions only.
- Optional end-to-end encrypted sync, through a server run by Infaris or one you host yourself ([docs/sync.md](docs/sync.md)).
- Sign in to sync with a code by email, on servers that use Infaris Auth: no password, and the recovery key or another computer unlocks your data.
- Tests for the shared app logic (Vitest) and the core (Go).
- CI, release, CodeQL and Scorecard workflows, issue forms and a pull request template.
- Discord: sign in with a QR code, the website, or email and password. Direct messages come in by themselves; you choose which servers do, and their channels start under Low priority.
- Signal. The installers have it; a core you build with `make core` stays pure Go and lists it as planned, see [docs/signal.md](docs/signal.md) for the build with Signal.
- Send to T3 Code, when it is on your computer: puts messages, with your question and their files, in the message box of the thread you had open last, another one or a new one. The middle mouse button on a message, or the button next to it, does it at once for the thread you had open last. Nothing is sent until you do that there.
- Photos and videos sent one after the other show as one album.
- Click a reaction to see who reacted with what, with a tab per emoji.
- A PDF opens in a window of its own, with zoom, search and print. Saving it is the button next to it.
- Word (.docx), Excel (.xlsx), csv and text files open in such a window too, without Office. Atrium reads them itself; the window runs no scripts and loads nothing from the internet.
- Select several messages, from the menu of one, to copy, forward, save or delete them together.
- Phone numbers and IBANs in a message copy with a click, an email address opens your mail program, and "tomorrow at 15:00" goes to your calendar. A message with a sign-in code has a button that copies it.
- Double-click beside a message to reply to it.
- The lines beside a chat are whole talks now, with what each was about, the message that says most, and how many messages, photos and links are in it. Worked out on your own computer.
- Older messages come in by themselves when you scroll up, without a button.
- All of WhatsApp (Numbers page): adds the older messages that WhatsApp already gave this computer. For everything before that Atrium can ask your phone, chat by chat, after you say so: WhatsApp then shows a notification on your phone for every 50 messages. Both go on after a restart. Photos and files from more than a month ago come when you look at them.
- Numbers: how much you wrote with each person and group, per year or in all, with who starts, how fast you answer, your hours and your emoji. And a Wrapped of the year. Everything is counted on your own computer.
- Dutch. The interface follows the language of your computer, or pick one under Settings, System. Times you type for a reminder work in Dutch too ("vrijdag 9 uur"). Account and sync is still in English.
- WhatsApp files over 25 MB wait until you click Download, also after a restart, and Atrium asks your phone for them when they left the servers. Smaller ones still come in by themselves, now after the message instead of before it.
- Instagram stories on the Status page, next to the WhatsApp updates. Atrium asks for them now and then and when you open the page, does not tell anyone that you looked, and removes them after a day. While it looks, the page shows where they will appear.
- Encrypted backups and restore (Settings, System): one file, one password, nothing leaves your computer.
- A view-once message is a small card ("Open it on your phone") instead of a long grey line. Its content is not kept.
- New chat finds people by name on networks that can search, not only in your address book.
- Optional: repeat pin, mute and mark as unread on the network itself (Settings, Accounts).
- After your computer slept, every account reconnects at once instead of when the network notices.
- Click the name above a message in a group for a card with the photo and number of that person, and a button to open your chat with them.
- Click a profile photo in the details, the member list or a group chat to see it large and save it.
- Click a member of a group to open the chat with that person, and copy a number or username from the details.

### Changed

- Clicking the name above a chat again closes the details, and the profile photo there is larger.
- Sync between your computers is faster: a change is usually on the other one within half a second, instead of about two. It also asks the server half as often.
- A notification from a group says who wrote the message, before the text.
- The AppImage starts on Linux without libfuse2, such as on Arch, Omarchy and Fedora. It puts itself in the menu of your desktop once, and uses your keyring under Hyprland, Sway and other window managers too.
- Signing in to a web mailbox with 1Password asks one 1Password account at a time and stops when it has the login, tells it when an account wants a passkey, and says sooner that a password was not accepted.
- Web mailboxes are ready before you open them: after a start Atrium opens as many as may stay awake, out of sight, so a click shows your mail at once and new mail comes in without waiting for the next check. Archive, trash and mark as read happen in that page, without loading Outlook again first. A button in a web mailbox moves it to Atrium itself, with the sign-in of Microsoft or an app password of Gmail, which is faster still ([docs/mail.md](docs/mail.md)).
- Mail is clearer about what it needs: an empty list says which mailbox waits for a sign-in and takes you there, a web mailbox has a "Sign in with 1Password" button only while you are signed out, says that it is opening instead of showing an empty page, and long lists of folders start with the first ten.
- In Settings, About the update buttons are next to the text instead of under it, and the download progress is a thin line at the bottom of the row.
- The details of a chat are calmer and shorter: change the photo with a button on it, four buttons with their name, and labels, sound and disappearing messages together in one list.
- Photos in a chat are sharper and a little larger. Atrium keeps larger, better thumbnails and asks for one with room to spare, so text and faces in a photo stay clear. The full size in the viewer is unchanged.
- On Windows, closing the window now keeps Atrium running in the tray, so messages keep arriving. Quit from the icon in the tray, or switch it off in Settings, This computer. A choice you saved earlier stays as it is.
- Connecting a network has a calmer page: everything on one card, with a large sign-in button and in three short lines what happens to your password.
- The line under the inbox only shows when something needs attention, such as an account that is not connected or no internet. It no longer counts the accounts that work.
- "Sign in again" opens the sign-in of that network, and an account that has a problem says what is wrong in words instead of a code.
- A new, calmer screen for making a sync account and signing in, one step at a time.
- New installers. The Windows wizard has one page with the choices, in the look of the app and in five languages; the Mac disk image shows where to drag Atrium.
- New logo: an arch that folds into a speech bubble. The default accent is teal instead of indigo, also for existing installs that still had the old default; indigo stays available in Appearance.
- A new WhatsApp account shows its chats sooner: Atrium starts 5 seconds instead of a minute after the last block of history.
- Two accounts on one network stay apart. One person who writes to both is two conversations, not one merged chat. Each account has its own button in the side bar to show only its chats. Each account has a colour of its own, and the inbox, the conversation, the timeline, the composer, the contact panel, notifications and the palette show which account a chat is on.
- Faster under load: no more hiccup when a notification sound plays, one message no longer renders the whole inbox, chats open and typing responds quicker, and the stored chats show without waiting for the networks to start ([docs/performance.md](docs/performance.md)).
- Atrium starts faster and search answers sooner on a big account: about a fifth less time until your chats show, and less than a third of the time for an ordinary search ([docs/performance.md](docs/performance.md)).

### Fixed

- "This file could not be fetched. Open it on your phone." for photos and files in older WhatsApp chats: Atrium now asks your phone for the message again and fetches the file when you look at it, also for lines that are already there. "Try again" really asks again, instead of repeating the first answer.
- WhatsApp messages no longer hang on “Sending…” on a connection that is dead without anybody noticing, for example after a change of Wi-Fi. Atrium checks the connection when you open a chat and when a message gets no answer within 5 seconds, makes a new one if needed and sends the message again. WhatsApp shows it once.
- The first WhatsApp message in a chat leaves faster: what WhatsApp has to be asked first is fetched when you open the chat.
- A message you write while a network has no connection waits and goes out by itself, in order, instead of failing at once. It says “Waiting for a connection…”.
- Try again works for every message that was not sent, also photos, voice messages, polls and places, and after a restart. Messages that were still on their way when Atrium closed no longer say “Sending…” for ever.
- A message the network refuses says so at once. It kept saying “Sending…” until you opened Atrium again.
- When sending takes more than 3 seconds, Atrium notes how long it took and what it waited for in a small file on your computer, without text, names or numbers ([docs/privacy.md](docs/privacy.md)).
- A chat you open from the command bar (Ctrl or Cmd+K, then Enter) has the cursor in the message field, so you can write at once.
- The buttons on a message go away once you have reacted with an emoji. They come back when you point at the message again.
- Messages go out at once. A message no longer waits until the network has heard that you were typing, or that you read the chat, which took a round trip to Signal or Telegram first. Photos show the moment you press Enter, and several photos, or a photo and the text after it, arrive in the order you sent them.
- Microsoft Teams shows your own profile photo on the button of an account in the side bar, instead of only a letter.
- Microsoft Teams shows its current logo in the official colours, instead of a white mark on an old purple.
- The messages, the message field and the selection bar line up in one column, and names, tabs and buttons no longer get cut off in a narrow window or inbox, also in Dutch.
- The same photo sent twice no longer confuses the photos in the details of a chat.
- AI agents and the commands work on Windows again: since Signal came with the installer, the program they start missed a file.
- Importing older messages no longer clears the unread count of a chat, and leaves no gap in a chat that is open.
- Updating on Windows shows a window with its progress instead of nothing, and Atrium opens again by itself when it is done, also after an update that went in when you quit. It takes less than half as long, and an old version started in the meantime says so and steps aside instead of holding the update up for minutes.
- When several newer versions came out, Restart to update installs the newest one at once, instead of one after another.
- "Copy text" and the other copy buttons work again in the desktop app. They always said "Could not copy".
- Slack: signing in on the website comes first now, and a captcha that expired or failed in the sign-in window makes room for a new one instead of staying stuck.
- With two accounts on one network in the same group, a message from the one no longer shows up as your own in the chat of the other. It counts as unread and sends a notification again, and the member list shows the other account as a member.
- The sync server answers health checks on its bare address too, so an uptime monitor no longer reports a working server as down.
- The emoji list opens right away. The first time after a start it could freeze the window for seconds, because every emoji was drawn at once; now only the rows in view are. A category button also jumps to the start of its category.
- A photo or video that did not load once no longer stays on "Not available". Atrium loads it again by itself, and after a few tries a click does it.
- WhatsApp: older photos, videos, stickers and files that your phone sends again now show up. Atrium stored them but left an empty line in the chat. What an earlier version left out is put back by itself.
- WhatsApp: a group in a community that has no photo of its own, such as the announcements, shows the photo of the community. A group photo that is new or changed no longer goes missing.
- When a network cannot deliver something, the chat says so in plain words, in Dutch too, and not in the connector's own terms.
- On a Mac, Atrium no longer keeps loading after an update while macOS waits for access to the keychain.
- A reaction that a network refuses no longer stays in the chat as if it was sent.
- Read receipts and "typing" now really go to the networks. Atrium made them, but the connectors never got them. Settings, Privacy turns them off, for everything or per chat.
- An avatar without a photo no longer shows a broken character when the name has an emoji; a name of only emoji shows that emoji, and a phone number shows a person.
- Atrium stays in front after you signed in on a website, instead of going behind other windows just when the account is connected.
- Sign-in windows that wait for a captcha no longer draw it again every second.
- Day labels after a system line in a chat, ordering of messages with the same timestamp, corrupted saved preferences crashing the app, and file names cut in the middle of an emoji.
