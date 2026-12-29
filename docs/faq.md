# FAQ

## What is Atrium?

A desktop app that puts your chats from several networks in one calm inbox. It runs on your computer, keeps your messages there and needs no server. Only the optional sync uses one. See the [README](../README.md).

## Is it free?

Yes, and open source under the AGPL-3.0. No paywall, no limit on accounts.

## Can I try it without connecting an account?

Yes. On the first page, choose **Look around first, with sample chats**. The chats and mail are made up, nothing connects to a network and nothing is sent. **Connect my own chats** at the top ends it. The sample chats are then removed, and your settings are as they were before.

## Do I need an Atrium account?

No. You add your accounts of the networks and that is it. There is an optional sync account for people who want their settings on more than one computer. It is off until you make one, goes through a server run by Infaris, or one you host yourself, and that server only sees encrypted records. Network sessions and message history are not synced. See [sync.md](sync.md).

## Where are my messages?

In a database on your computer. [privacy.md](privacy.md) lists every file and everything that can leave the computer.

## Does Atrium send anything to you?

No. It has no analytics, no crash reports and no telemetry. It only talks to the networks you connect, to GitHub to look for a new version (you can turn that off in Settings, About), and, if you choose to use them, to an AI service of your choice, a GIF service and a sync server (which only gets encrypted records and what is needed to sign you in, see [privacy.md](privacy.md)).

## Which networks work?

WhatsApp, Telegram, Slack, Microsoft Teams, Instagram, Messenger, LinkedIn, Google Messages, X, Bluesky, Discord, Signal and Snapchat are built in, and so are the agents of [T3 Code](t3code.md). The [README](../README.md) has a table. Atrium is still early and has not yet been tested with real accounts on every network, so expect rough edges, and tell us what you find.

## Can I call with it?

Yes, one person at a time, with or without video, on WhatsApp and Telegram. Use the phone or the camera above the chat. A call to you rings in Atrium and still on your phone too. **Calls**, under More in the side bar, has the calls of all your chats. This is new and not yet tested with real accounts, so keep your phone near for a call that matters, and never count on Atrium for an emergency number.

During a call you can share a screen or a window with the button next to the camera, and see what the other person shares. Your screen takes the place of your camera, and goes without the sound of your computer. The browser of a phone cannot share a screen.

Group calls and calls on other networks do not work. A call on another network that Atrium hears about shows in the chat, and you answer it on your phone. Atrium only knows the WhatsApp calls that came while it was connected.

The WhatsApp side is a community project, [meowcaller](https://github.com/purpshell/meowcaller), that worked out how its calls go. WhatsApp does not support it and can change it at any time. The sound is standard Opus, which the WhatsApp apps also use with devices that do not have their newest codec.

## Can my account be banned?

It can. Atrium is not an official app of any network. Networks may limit, lock or ban accounts that use unofficial clients, and some do. Start with an account you can afford to lose, do not send in bulk, and keep the official app on your phone. Atrium cannot remove this risk.

Atrium does make it smaller. It keeps every account at a calm pace, also when an AI agent, scheduled messages or forwarding to many chats would go faster:

| | Goes at once | After that |
| --- | --- | --- |
| Messages on WhatsApp, Signal, Telegram, Discord, Google Messages and Bluesky | 20 | One every 3 seconds |
| Messages on Instagram, Messenger, LinkedIn, X and Snapchat | 15 | One every 5 seconds |
| Messages on Slack and Microsoft Teams | 20 | One every second |
| Adding people to a group | 20 | One every 5 seconds |
| Looking up people | 40 | One every 30 seconds |
| New chats and groups | 20 | One every 2 minutes |

It works the same in the app, in the browser and with Atrium in the cloud. You do not notice this in ordinary chatting. A message that has to wait shows as being sent, and the one you wrote last goes first. The limits on people do not count for Slack and Teams. No network tells what it allows, so these numbers are a careful guess, and they start again when you restart Atrium.

What you can do yourself: write to people who know you, do not connect an account that you just made, leave **All your messages** off for a network that is strict, and stop when a network gives a warning.

## Can I get all my old messages?

By itself a network only gives Atrium the newest messages of a chat, up to a few hundred. Older ones come in while you scroll up. To get all of them, open Numbers and choose the network under **All your messages**.

- **WhatsApp** has them on your phone. What it gave this computer while linking comes in without your phone. For the rest Atrium asks your phone, and WhatsApp shows a notification there for every 50 messages.
- **Signal** hands over your history once, while linking. All it gave is on this computer; there is no way to ask for more later.
- **Telegram, Discord, Slack, Microsoft Teams, Instagram, Messenger, LinkedIn, X and Google Messages** are asked page by page, with a pause in between that is longer for a stricter network. That can take days. It is more than a person normally reads, so the risk of the question above gets larger: they can limit or lock an account for it.
- **T3 Code** has them on the computer where it runs, so nobody else is asked.
- **Bluesky and Snapchat** do not give older messages.

It gets your direct and group chats, not the channels of Discord servers, Slack workspaces and teams, and not the answers in Slack threads. Files over 1 MB come when you look at them. End-to-end encrypted chats on Messenger stay without their old messages until you press **Old encrypted messages** next to the account in Settings, Accounts: that asks for the PIN or the recovery code that you chose in Messenger.

## What works with Microsoft Teams?

Direct, group and meeting chats, and the channels of your teams, with files, reactions, edits, mentions and older messages. Channels start under Low priority, so they do not fill your inbox. You can set your status, a status message and your automatic replies with **Status** next to the account in Settings, Accounts, and put the link to a new meeting in a message. Calls and meetings themselves do not work. A sticker goes as a picture, a poll as a numbered list and a location as a map link. Atrium cannot see whether others read your message.

Work, school and personal accounts can sign in. Personal accounts are the least tested. Atrium signs in as the Teams app itself, so nobody has to register an app at Microsoft, but your organisation can see the sign-in in its logs and can block it. For an account of your employer or a customer, ask first whether an unofficial client is allowed: the messages are kept in a plain database on your computer (see [privacy.md](privacy.md)).

The connector is a community project, [YourSandwich/mautrix-teams](https://github.com/YourSandwich/mautrix-teams), not one of the mautrix team. Atrium pins the exact version it uses.

## How does Snapchat work?

Snapchat only lets its own apps in. So Atrium runs the official [Snapchat for Web](https://www.snapchat.com/web) in the background, signed in as you, and reads your chats from it. That has some limits:

- You can read, send, answer and delete text messages, and react with the reactions that Snapchat has. Photos, videos and voice messages that stay in a chat show in Atrium, but you cannot send them. Text drawn on a video is missing. Stickers and shared stories show as a line that says to open Snapchat.
- A Snap shows as a card. Atrium never opens it, so the sender does not hear that you did.
- Messages go away when Snapchat removes them after reading (a day, by default). In a chat that deletes after viewing, they stay five minutes. Saving a message in Snapchat after it came in does not keep it in Atrium.
- It needs the Atrium desktop app; the core alone cannot do it.
- It does not work in the [cloud](cloud.md), but its chats can [show beside those of the cloud](cloud.md#the-chats-of-this-computer-beside-it) while your computer is on.
- When Snapchat changes its website, it can stop working until Atrium has an update.
- Snapchat does not allow unofficial apps and can restrict an account for it.

## Is Atrium made by, or approved by, any of these networks?

No. Names and logos belong to their owners and are only used to show which network a chat belongs to.

## Why does Telegram ask for keys?

Telegram wants every app to use its own `api_id` and `api_hash`. You make them yourself, for free, at my.telegram.org. Atrium asks once and keeps them on your computer.

## Why is Signal missing in my own build?

Signal's connector builds on a Rust library, and Atrium keeps its core in pure Go so it builds the same on every system. A build with Signal needs a C compiler and a separate step per system. The installers have it; [signal.md](signal.md) has the scripts to do the same.

## Does Atrium use Matrix?

Only as a detail of how the connectors are built. They were made for Matrix, so Atrium runs them with a small adapter in the same process. There is no Matrix server and no Matrix account. See [architecture.md](architecture.md).

## Why do two chats of the same person show as one?

When Atrium knows that a person on WhatsApp and on Instagram is the same person, it shows one conversation and says on every message which network it used. You can merge them yourself too: right-click a chat, **More**, **Edit chat…**, **Merge with another contact**, or press Ctrl+M (⌘M on a Mac). To split them again, point at an account in the details of the chat and choose **Unmerge**.

The same goes for several accounts of yours on one network: everything with one person is one conversation. The button beside the name above the messages shows one account on its own, and the button next to the message field chooses the account you send from. It also lists your accounts that have no chat with this person yet.

## Can I see how often somebody opens our chat?

At the least, yes. The app of the other person says once that a message was read, and nothing when they open the chat again to look. So no network can tell the exact number. But reading something new, writing, reacting, voting and changing a message all take an open chat, and Atrium has the times of those. **Numbers**, in the details of a direct chat, counts them as visits: what happens within half an hour is one. So the real number can only be higher. For somebody who turned off read receipts it leaves out when they only read.

On WhatsApp every signal that they read or played something counts, also when there was nothing new, such as a voice message they play later. Other networks do not say when that was, or tell the last one again after every start, so there only something new counts. With **Show who typed, but sent nothing** on in Settings, Privacy, those moments count too.

Atrium counts this on your own computer, from what the networks tell it anyway. It sends nothing to the other person to find out more.

## Why is it an Electron app?

One codebase for Windows, macOS and Linux with the same behaviour. The speed comes from the local database. See [performance.md](performance.md).

## Can I script it?

Yes. The core has a documented local API: [api.md](api.md). Start `atriumd`, read the port and token it prints, and use any HTTP client.

## I use Beeper or another app. Can I switch quickly?

Yes. Choose **Bring accounts over from another app** in Settings, Accounts. You sign in to each network once more, one after another. See [switching.md](switching.md).

## Can my AI agent use Atrium?

Yes, over MCP or from the command line, once you turn on **Let AI agents use Atrium** in Settings, AI and speech. You choose whether it may only see your accounts, also read, or also send, edit and delete messages, with or without your yes each time. You always sign in yourself. See [ai-agents.md](ai-agents.md).

## Is there a phone app?

No, but Atrium in the browser works on a phone. See [web.md](web.md) and the [roadmap](../ROADMAP.md). You can also hear and answer your messages by voice on the way, with Siri or a page on Android. See [hands-free.md](hands-free.md).

## Can I use it in a browser?

Yes, with an Atrium account and your computer on. Your mail is there too when you [allow it](web.md#mail). See [web.md](web.md). With an [always-on Atrium](always-on.md) on a server of your own the computer can be off, and all your devices show the same accounts and chats.

## How do I run the core without the app?

Build it with `make core`, then run `core/bin/atriumd --data-dir <folder>`. Add `--demo` for sample data that connects to nothing.

## How do I report a security problem?

Privately. See [SECURITY.md](../SECURITY.md).

## How do I add a network?

See [adding-a-network.md](adding-a-network.md).
