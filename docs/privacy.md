# Privacy

Atrium is local-first. This page says exactly what is stored where and what leaves your computer.

## What leaves your computer

1. **Traffic to the networks you connect.** WhatsApp, Telegram, Slack and the others are reached directly from your computer by the connector for that network, like their own apps would. The network sees what it sees from any client of that kind: your account, your messages, your IP address (or the one of your proxy), and that the client is not the official one.
2. **Your mail, when you add a mailbox.** A Microsoft, Gmail or IMAP mailbox is reached directly from your computer. For Microsoft you sign in on its page in your own browser, which sends the result back to a port on your computer that is open for that moment only. A web mailbox is the web page of the provider: Microsoft or Google see what they see from a browser, including what their page itself measures. When you type an address to add, Atrium asks your DNS server who handles mail for that domain. Pictures from the internet in a mail stay out until you click **Load images**, because they tell the sender that you opened it. The key button in the bar of a web mailbox asks the command line tool of 1Password (`op`) for one login, after you allow it in the 1Password app, and types it into the sign-in page of that mailbox, only when the login is saved for that site. Atrium keeps no password: it is held in memory for the length of the sign-in and goes to no script, log or file.
3. **Looking for updates.** On by default. Shortly after it starts and then every few hours, Atrium asks GitHub for the releases of this project. When there is a newer one it downloads it from GitHub (where this kind of copy can install it itself). The request names the app and its version and carries no account, install or user id; as with any web request, GitHub sees your IP address. Turn it off with **Update automatically** in Settings, About: then Atrium only asks when you press "Check for updates".
4. **Three things you turn on yourself:**
   - **Voice messages as text.** Only when you press **Download** in Settings, Extras. Atrium then gets the speech model (660 MB) from Hugging Face, which sees your IP address and that Atrium asks for it. After that your computer turns voice messages into text by itself: the recordings and the text go nowhere. Removing the model there takes it off your disk; the texts stay with their messages.
   - **AI helpers** (translate, summarise, help with writing a mail, transcribe a voice message when the speech model is not on your computer). Only when you add your own key and use one of them. The text of that message, chat or mail, or the audio of that voice message, goes to the address you set in Settings (OpenAI-compatible; your own local model on this computer or network works too). Nothing is sent otherwise.
   - **GIF search.** Only when you add your own key. What you type goes to the GIF service, and the chosen GIF is downloaded from it.
5. **An AI agent you connect.** Off by default. With **Let AI agents use Atrium** on, an agent on this computer can read your list of accounts: network, name, handle (often your phone number or username) and connection state. If you choose a higher level it can also read all your chats, contacts and files, and at the highest levels act in your name. What the agent does with that, such as sending it to the company behind its model, is up to that agent. It never gets passwords, codes or keys. Mail has a level of its own, and starts with nothing. See [ai-agents.md](ai-agents.md).
6. **Optional sync account.** Off unless you create one. It goes through `atrium-sync.infaris.app`, a server that Infaris runs, or through one you host yourself: press **Change** on the sign-in page to name another. That server sees encrypted records, the account name you chose, or a user id when the server signs people in by email, when you sign in, how large the account is and the address your requests come from (for limiting attempts; the sync program does not log it). It cannot read names, settings or drafts. Opening Settings, Account and sync while you are signed out already asks the server how it signs people in; that request carries nothing about you, but the server sees your IP address. With sign-in by email, your computer also contacts Infaris Auth, the service that server uses: it gets your email address and sends you the code. Network sessions, message history and attachments are not synced. See [sync.md](sync.md).
7. **Atrium in the browser.** Off by default. With **Open this computer in the browser** on, your computer keeps a connection to the sync server, and a browser that is signed in to your account can read and answer your chats through it. What passes is encrypted from the browser to your computer. The server sees which devices are connected, when and how much they send. The page itself comes from that server, so only use it with one whose owner you trust. See [web.md](web.md#what-you-trust).
8. **An always-on Atrium.** Off unless you run one on a server yourself. The networks are then connected there, and your messages and network sign-ins are stored there, not encrypted. Whoever manages that server can read them. The app and the browser reach it through the sync server, encrypted from end to end. See [always-on.md](always-on.md). Your mail stays on your computers.
9. **Atrium in the cloud.** Off by default, and only there when the owner of your sync server offers it. The same as 8, but that owner runs it for you. Your messages and network sign-ins are stored there and the service gets the key of your account, so whoever runs it can read them and what your account syncs. Turning it off removes everything there; backups of the server may keep it longer. See [cloud.md](cloud.md).
10. **Hands-free.** Off by default, and every part has its own switch.
    - At your computer, the recording of what you say goes to the AI service you set in Settings, to become text. With **Listen for “Atrium”** on, that is every sentence near the microphone. The voice that reads to you is one of your system; some systems make a few of their voices online. **Understand more with AI** also sends commands that Atrium does not know, and voice messages from others, unless the speech model for voice messages is on this computer.
    - On a phone or watch, Apple (Siri) or Google (Chrome) turns your voice into text under their own terms, and Siri also gets the text it reads out. What you say and hear goes through the tunnel you set up yourself. Its operator sees that there is traffic; with Cloudflare the traffic is decrypted there, with Tailscale Funnel it is not.
    - Notifications go through `ntfy.sh`, or a server you name. It sees the topic, the time and your IP address, and with **Put the text in the notification** on, also the text.
    - An agent in T3 Code gets your words and the messages you hand to it, and passes them to the AI service you use there.

    See [hands-free.md](hands-free.md).

Reading your accounts from Beeper stays on this computer: Atrium asks the Beeper app itself, after you approve it there, takes only the list of accounts and gives the access back. See [switching.md](switching.md).

With an Instagram account connected, Atrium also asks Instagram for the stories of the people you follow: about once an hour, and when you open the Status page (at most every ten minutes). They are stored on your computer and removed after 24 hours.

That is all. There is no Atrium account you have to create, no server of ours that the app contacts unless you open or use sync, no analytics, no crash reports and no ads. The app does not load images or fonts from the internet: its content security policy only allows the local core.

**Send to T3 Code** (only shown when that app is on your computer) hands the messages you choose to T3 Code, which gives them to the AI service you use there once you press send. Files go along as a copy in the `atrium-t3code` folder of your temporary files, and copies older than a week are removed the next time. To show your threads, Atrium reads their titles from T3 Code's own files on your computer; they go nowhere.

If you set a proxy in Settings, the connections to the networks, the update check and download, web mailboxes and the three optional things above go through it. Gmail and IMAP mailboxes only go through a SOCKS proxy; with an HTTP proxy they connect directly. The connection between the app and the core on your own computer never does.

## What is stored on your computer

The app keeps its files in its data folder: `%APPDATA%\Atrium` on Windows, `~/Library/Application Support/Atrium` on macOS and `~/.config/Atrium` on Linux (or the folder of your choice if you start the core yourself with `--data-dir`).

| What                                                                                            | Where                                        | Notes                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Accounts, chats, messages, contacts, labels, reminders, scheduled messages, search index        | `core/atrium.db` (SQLite)                    | Text of messages and names are stored in clear.                                                                                                                                                                         |
| What is said in voice messages, once turned into text | `core/atrium.db` | In clear, like the messages. Goes when the message is deleted. |
| The speech model, if you downloaded it | `speech/` | 660 MB. Not part of a backup. |
| Pictures, files, voice messages, avatars                                                        | `core/media/`, named by content hash         | Served only to the local app.                                                                                                                                                                                           |
| Network sessions and keys (what keeps you logged in)                                            | `core/bridges/<network>.db`                  | Kept by the connectors. Anyone who can read this folder can act as you on that network.                                                                                                                                 |
| Hands-free settings with the key of your phone, and what agents answered | `core/handsfree/` | Readable only by your user account. The key opens the page for your phone. |
| Snapchat for Web, if you connected Snapchat                                                     | `Partitions/snapchat-<random>`               | Cookies and storage of the Snapchat website, like in a browser. Anyone who can read this folder can act as you on Snapchat. Not part of a backup: sign in again after restoring one.                                    |
| Telegram API keys, if you entered them                                                          | `core/bridges/telegram-app.json`             | Readable only by your user account.                                                                                                                                                                                     |
| Key for AI agents, and a copy of the core that agents start                                     | `core/agent/`                                | The key exists only while access for agents is on. It opens what you chose under What agents may do, and changes with every start.                                                                                      |
| Mailboxes and mail of Gmail and IMAP                                                            | `core/mail.db`                               | In clear, like the chats. The newest 500 messages per folder you open, and what you searched for or scrolled to. Not in a backup: it comes from the server again.                                                       |
| Passwords of Gmail and IMAP mailboxes, and the key that Microsoft gave for a mailbox                                                           | The keychain of your system                  | On a computer without one, in `core/mail-passwords.json`, readable only by your user. The mailbox says which of the two it is.                                                                                          |
| The newest mail in the inbox of web mailboxes                                                   | `core/mail.db`                               | Also what a search there found. Only what the list in the page shows: sender, subject, first words, time and whether you read it. In clear. At most 300 lines per mailbox, gone after 3 days without seeing them. Signing out removes them.             |
| Sign-ins of web mailboxes                                                                       | `Partitions/mail-...`                        | The cookies and storage of that web page, as in a browser and not encrypted by Atrium. Removing the mailbox removes them.                                                                                               |
| AI and GIF keys                                                                                 | `secrets.json`                               | Encrypted by your system keychain. If the system has none, the app refuses to save them.                                                                                                                                |
| Settings, drafts, snippets, shortcuts                                                           | The web storage of the app window            | No message history. Drafts are the text you started typing. With a sync account, most of these (not the address of an AI service, not keys) also go to your sync server, encrypted.                                     |
| Sync sign-in (session and the key of your sync account)                                         | `core/sync/credentials.json`                 | Sealed with DPAPI on Windows, so a copy on another Windows user or computer is useless. On macOS and Linux it is only readable by your user (mode 0600), with no keychain use yet. Anything running as you can read it. |
| Window position and desktop settings (tray, start at login, shortcut, proxy, automatic updates) | `window-state.json`, `desktop-settings.json` | A proxy password, if you set one, is part of that address: prefer a proxy without one.                                                                                                                                  |
| Logs                                                                                            | Printed by the core while the app runs       | Meant to hold no message text, tokens or phone numbers. Check before you share one.                                                                                                                                     |
| Messages that took long to send | `core/slow-sends.log` | Only when sending took more than 3 seconds: the network, the kind of message, how long and what it waited for. No text, names or numbers. It stays on your computer and does not grow past 400 KB. |

A downloaded update waits outside the data folder until it is installed: in `%LOCALAPPDATA%\atrium-app-updater` on Windows, in `~/.cache/atrium-app-updater` on Linux and beside the app on macOS. It holds no data of yours.

Atrium does not encrypt the data folder. Use full disk encryption (BitLocker, FileVault, LUKS) so a lost laptop is not a lost inbox.

## Backups

Settings, System makes one encrypted file with your messages, accounts and network sessions, and the photos and files if you want. Whoever has the file **and** its password can read your messages and act as you on the networks, so choose a strong password and keep it somewhere safe: nobody can recover it. The file goes where you save it and nowhere else. Restoring keeps what it replaces in a `before-restore-...` folder in the data folder; delete that folder when you no longer need it.

## The local API

The core listens on `127.0.0.1` only, on a random port, with a random token that exists in memory and changes with every start. Other users on the computer and web pages in your browser cannot use it: the token is needed, the `Host` and `Origin` are checked. The event stream does not take the token in its address: it opens with a ticket that works once and for 30 seconds. See [api.md](api.md#access-rules).

## A lost or stolen computer

Atrium has no lock of its own. Whoever can use the app on an unlocked computer, or read your user's files, can read your messages and the data folder, act as you on the networks (the sessions in `core/bridges`) and, if you have a sync account, use it and change its password. Full disk encryption and a screen lock are what protect you here. If it happens: sign out the linked devices on each network, and from another computer sign the lost one out of your sync account with your password (that replaces the key, so the copy cannot read what is written after). What was copied before stays copied. See [sync.md](sync.md#a-stolen-device-that-is-unlocked-or-malware-as-you).

## Signing in

Some networks sign you in on their own website. Atrium opens that page in a separate window with a throw away session, waits for the sign-in to finish, takes only the values the connector asked for (for example two cookies) and closes the window, which drops the session. Passwords you type in Atrium go to the network and are not stored.

Snapchat is different: its website keeps running in the background after you signed in, so that session stays on your computer until you remove the account. The page loads what Snapchat puts on it, as it would in your browser.

## "Read privately" and typing

Settings, Privacy lets you stop Atrium from telling a network that you read a message or are typing, for everything or per chat. "Read privately by default" does both for every chat, also new ones; a chat with its own choice keeps it. Some networks only show these when both sides share them, and some cannot hide them: Atrium only changes what it sends.

## Removing your data

- **One account:** remove it in Settings, Accounts. This logs it out and deletes the local data of that account, its chats and messages.
- **Everything:** quit Atrium and delete its data folder.
- **On the networks:** what you sent or received stays there. Atrium cannot delete it for the other side.

## Bug reports

You decide what to share. Read a log before you paste it, and leave out names, numbers, message text, tokens and cookies. See [../SECURITY.md](../SECURITY.md) for security problems, which you should report privately.
