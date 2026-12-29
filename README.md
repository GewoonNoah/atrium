<p align="center">
  <img alt="" src="docs/images/logo.svg" width="96" height="96">
</p>

<h1 align="center">Atrium</h1>

<p align="center">
  <strong>One calm inbox for all your chats and mail.</strong><br>
  WhatsApp, Telegram, Signal, Instagram, Slack, Gmail and more in one desktop app.<br>
  Open source, and your messages stay on your own computer.
</p>

<p align="center">
  <a href="https://github.com/IAMichan/Atrium/releases"><img alt="Download for Mac" src="docs/images/download-mac.svg"></a>
  <a href="https://github.com/IAMichan/Atrium/releases"><img alt="Download for Windows" src="docs/images/download-windows.svg"></a>
  <a href="https://github.com/IAMichan/Atrium/releases"><img alt="Download for Linux" src="docs/images/download-linux.svg"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#networks">Networks</a> ·
  <a href="#mail">Mail</a> ·
  <a href="#privacy-and-security">Privacy</a> ·
  <a href="#risks">Risks</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/faq.md">FAQ</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

<p align="center">
  <a href="https://github.com/IAMichan/Atrium/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/IAMichan/Atrium/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/IAMichan/Atrium/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/IAMichan/Atrium?include_prereleases&amp;label=release&amp;color=057a70"></a>
  <a href="https://github.com/IAMichan/Atrium/releases"><img alt="Total downloads" src="https://img.shields.io/github/downloads/IAMichan/Atrium/total?color=057a70"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/IAMichan/Atrium"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/IAMichan/Atrium/badge"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-057a70"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img alt="The Atrium inbox: chats from several networks in one list, with a WhatsApp and Instagram conversation merged into one" src="docs/images/inbox-light.png">
</picture>

<p align="center"><sub>Shown with sample data.</sub></p>

> [!WARNING]
> **Atrium is an early beta that uses unofficial clients.** Not every network has been tested with real accounts, and a network may restrict or ban your account. Read the [risks](#risks) before you connect one.

## Why Atrium

- **One inbox.** Every chat in one list, with tabs and filters for what is unread, snoozed or low priority.
- **One person, one conversation.** Merge a friend's WhatsApp and Instagram into a single chat.
- **Yours.** Messages, contacts and media live in a database on your computer. No Atrium account, no subscription, no telemetry.
- **Fast.** Search runs locally: about 10 ms for a common word in a test inbox of 500,000 messages ([measurements](docs/performance.md)).
- **Easy to switch.** Atrium reads which accounts you have in Beeper, or you tick the networks you use in another app, and takes you through the sign-ins one by one ([how it works](docs/switching.md)).
- **Works with your AI agent.** Let Claude Code, Codex or another MCP client catch up on your chats, write and edit messages, tidy up and change settings, or script it all from the command line. Off by default; you choose how much it may do and approve what it sends ([how it works](docs/ai-agents.md)).
- **Voice and video calls.** Call one person on WhatsApp or Telegram, answer when they call you, and see all your calls on one page. New, and not yet tested with real accounts.
- **Hands-free.** Hear your messages and answer by voice, at your computer or on the way with AirPods, Apple Watch or Android. Hand a message to a coding agent in T3 Code, hear when it is done and send the result back ([how it works](docs/hands-free.md)).
- **Made for the keyboard.** Press <kbd>Ctrl</kbd> <kbd>K</kbd> (<kbd>⌘</kbd> <kbd>K</kbd> on a Mac) to search your chats, mail and calendar or run a command.
- **Open.** The whole stack is AGPL, and a [documented local API](docs/api.md) lets you script your own inbox.

You also get snooze, reminders, labels, rules, words that always notify, one page with the files of all chats, saved messages, WhatsApp communities, quiet hours, a passcode, notifications on your phone, scheduled send, undo send, voice notes, voice messages as text, polls, reactions, edit and delete, chat export and encrypted backups. What works differs per network; Atrium greys out what a network does not support.

<details>
<summary><strong>Optional extras, all off until you set them up</strong></summary>
<br>

- **AI assistance** through an OpenAI-compatible URL that you choose, a model on your own computer (Ollama, LM Studio) or your own Claude Code. It can suggest the rest of a message while you type: Tab takes it.
- **GIF search** with your own GIPHY key.
- **Sync between your computers**, end-to-end encrypted, through a server run by Infaris or one you host yourself. It does not sync network sessions or message history. See [docs/sync.md](docs/sync.md).

</details>

## Networks

| | Network | How you sign in |
| :---: | --- | --- |
| <img alt="" src="docs/images/networks/whatsapp.svg" width="24"> | **WhatsApp** | QR code or phone number |
| <img alt="" src="docs/images/networks/telegram.svg" width="24"> | **Telegram** | QR code or phone number, with [your own free API keys](docs/faq.md#why-does-telegram-ask-for-keys) |
| <img alt="" src="docs/images/networks/instagram.svg" width="24"> | **Instagram** | Browser, or username and password |
| <img alt="" src="docs/images/networks/messenger.svg" width="24"> | **Messenger** | Facebook or Messenger sign-in page, or username and password |
| <img alt="" src="docs/images/networks/slack.svg" width="24"> | **Slack** | Email code, or the workspace sign-in page |
| <img alt="" src="docs/images/networks/teams.svg" width="24"> | **Microsoft Teams** | Microsoft sign-in page, or a code in your browser. Chats and channels, [no calls](docs/faq.md#what-works-with-microsoft-teams) |
| <img alt="" src="docs/images/networks/linkedin.svg" width="24"> | **LinkedIn** | Browser, or username and password |
| <img alt="" src="docs/images/networks/google-messages.svg" width="24"> | **Google Messages** | QR code, or Google sign-in with emoji check |
| <img alt="" src="docs/images/networks/x.svg" width="24"> | **X** | Browser, username and password, Google or Apple |
| <img alt="" src="docs/images/networks/bluesky.svg" width="24"> | **Bluesky** | App password |
| <img alt="" src="docs/images/networks/discord.svg" width="24"> | **Discord** | QR code, browser, or email and password |
| <img alt="" src="docs/images/networks/snapchat.svg" width="24"> | **Snapchat** | Browser. Shows photos and voice messages, sends text only, [through Snapchat for Web](docs/faq.md#how-does-snapchat-work) |
| <img alt="" src="docs/images/networks/signal.svg" width="24"> | **Signal** | QR code |
| <img alt="" src="docs/images/networks/t3code.svg" width="24"> | **T3 Code** | One click on the same computer, or a pairing link. [Your coding agents as chats](docs/t3code.md) |

All of these are in the installers. A core you build yourself needs [an extra step](docs/signal.md) for Signal. Not every network has been tested with real accounts yet. Something not working? [Report a network problem](https://github.com/IAMichan/Atrium/issues/new?template=network_problem.yml).

## Mail

| Mailbox | How it works |
| --- | --- |
| **Gmail** | With an app password, in one inbox with your other mail. Or Gmail on the web. |
| **IMAP** | Any provider that lets mail programs in: iCloud, Fastmail, your own domain. |
| **Microsoft 365**, **Outlook.com** | You sign in with your own browser, and the mail is in the same inbox. |
| **Outlook on the web** | For when your organisation does not allow that. Every mailbox is a web page of its own. You sign in at Microsoft as in a browser, so your organisation does not have to register an app. |
| **Own Exchange** | The web mail, in the same way. |

Ten mailboxes with ten different sign-ins are fine: only the pages you use stay in memory. More in [docs/mail.md](docs/mail.md).

### Calendar

Your appointments next to your chats and mail: Calendar by Infaris, Google, iCloud, Microsoft, any CalDAV server and iCal addresses. They are on your computer, so the page opens at once, or in the cloud, so they work with your computers off. More in [docs/calendar.md](docs/calendar.md).

## Install

Not sure yet? Atrium can show sample chats first, so you can look around before you connect an account.

Open the [releases page](https://github.com/IAMichan/Atrium/releases) and take the file for your system from the newest beta, at the top.

| System | Download | Also available |
| --- | --- | --- |
| **Mac**, macOS 13 or newer | `Atrium-mac-arm64.dmg` (M1 or newer)<br>`Atrium-mac-x64.dmg` (Intel) | `.zip` |
| **Windows** 10 or newer | `Atrium-win-x64.exe` | `.msi`, portable `.exe` |
| **Linux**, x64 | `Atrium-linux-x64.AppImage` | `.deb` |

The builds are not signed by Apple or Microsoft yet, so your system warns you the first time:

- **Windows:** choose *More info*, then *Run anyway*.
- **Mac:** open Atrium once, then choose *Open Anyway* under System Settings, Privacy & Security.

To check a download, compare it with `SHA256SUMS` in the release, or run `gh attestation verify <file> --repo IAMichan/Atrium`.

## How it works

```mermaid
flowchart LR
  app["Atrium app<br>Electron, React"] <-->|"local API<br>127.0.0.1"| core["atriumd<br>Go"]
  core <--> db[("SQLite database<br>on your computer")]
  core <-->|"direct connection"| nets["WhatsApp, Telegram,<br>Slack, ..."]
```

The app talks to a small core on your own computer, and the core talks directly to each network. There is no Atrium server in between. The connectors come from the open-source [mautrix](https://github.com/mautrix) project, and for Teams from [a community project](https://github.com/YourSandwich/mautrix-teams) built on it. They run inside the core, without a Matrix server. More in [docs/architecture.md](docs/architecture.md).

## Privacy and security

- **Local.** Chats, contacts and media stay on your device, except for what you send to a network or to an extra you turned on.
- **No telemetry.** Atrium only asks GitHub for new versions, without any id. You can turn that off in Settings, About.
- **Closed off.** The core listens on `127.0.0.1` only and requires a random token. Browser sign-ins run in an isolated session that is discarded afterwards.
- **Keys in your keychain.** GIPHY and AI keys are encrypted with the keychain of your operating system.
- **Not encrypted at rest yet.** The database is a plain file, so use full-disk encryption.

Every file and every connection is listed in [docs/privacy.md](docs/privacy.md). Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Risks

- Atrium uses unofficial clients. That can violate a network's terms of service.
- Networks may rate-limit, restrict or ban accounts that use them. Atrium keeps to a calm pace to make that less likely, but cannot rule it out ([what it does](docs/faq.md#can-my-account-be-banned)).
- Use it at your own risk, and start with an account you can afford to lose.

Atrium is not affiliated with or endorsed by any network. Names and logos belong to their owners and are used only to show which network a chat is on.

## Build from source

You need Go (the version in [core/go.mod](core/go.mod)) and Node.js 22.12 or newer. No C compiler is needed.

```sh
git clone https://github.com/IAMichan/Atrium.git
cd Atrium
```

**1. Build the core**

```sh
# macOS and Linux
(cd core && CGO_ENABLED=0 go build -trimpath -o bin/atriumd ./cmd/atriumd)
```

```powershell
# Windows (PowerShell)
cd core; $env:CGO_ENABLED = "0"; go build -trimpath -o bin/atriumd.exe ./cmd/atriumd; cd ..
```

**2. Start the app**

```sh
cd app
npm ci
npx install-electron --no   # downloads Electron
npm run dev
```

`npm run dist` builds an installer for your system in `app/release`. To see the interface without connecting anything, run `npm run dev:web`: it opens in a browser with mock data. If you have `make`, run it in the root for a list of shortcuts.

## Contributing

Contributions are welcome, and testing a network with a real account helps a lot right now. Start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).

| You want to | Go to |
| --- | --- |
| Ask a question or share an idea | [Discussions](https://github.com/IAMichan/Atrium/discussions) |
| Report a bug or a network that fails | [New issue](https://github.com/IAMichan/Atrium/issues/new/choose) |
| Report a vulnerability, in private | [Security policy](SECURITY.md) |
| See what is planned or what changed | [Roadmap](ROADMAP.md), [Changelog](CHANGELOG.md) |

## Documentation

- **Use Atrium:** [FAQ](docs/faq.md) · [Switching](docs/switching.md) · [Mail](docs/mail.md) · [Calendar](docs/calendar.md) · [AI agents](docs/ai-agents.md) · [T3 Code](docs/t3code.md) · [Hands-free](docs/hands-free.md) · [Privacy](docs/privacy.md)
- **On more devices:** [Sync](docs/sync.md) · [Browser](docs/web.md) · [Always-on](docs/always-on.md) · [Cloud](docs/cloud.md)
- **Build on it:** [Architecture](docs/architecture.md) · [Local API](docs/api.md) · [Mail API](docs/api-mail.md) · [Adding a network](docs/adding-a-network.md) · [Signal](docs/signal.md) · [Performance](docs/performance.md)

## License and credits

[GNU AGPL v3.0 only](LICENSE), the same license as the bundled connectors. Third-party licenses are listed in [NOTICE](NOTICE).

Atrium stands on the work of [mautrix](https://github.com/mautrix), [whatsmeow](https://github.com/tulir/whatsmeow) and many other open-source libraries. Thank you.
