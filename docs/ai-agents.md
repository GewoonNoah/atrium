# AI agents

An AI agent on your computer, such as Claude Code or Codex, can work in Atrium for you: catch up on what you missed, find a message, answer, tidy up your inbox, connect accounts and change settings. You decide how much it may do.

## Connect your agent

1. In Atrium, open Settings, AI and speech and turn on **Let AI agents use Atrium**. It is off by default.
2. Choose **What agents may do**.
3. Choose your agent, copy the text and run it once in a terminal. For other agents, paste the JSON in their MCP settings.
4. Ask your agent, for example:
   - "What did I miss today?"
   - "Tell Sanne that I will be ten minutes late."
   - "Fix the typo in my last message to the team."
   - "Archive every group chat that is quiet since March."
   - "Remind me tomorrow at 9 to answer Tom."
   - "Move everything from Beeper to Atrium."
   - "Turn on dark mode and mute notifications until Monday."
   - "Find an hour with Sanne next week and put it in my calendar."
   - "What was said in that voice message from Tom?"
   - "Mute every group chat about the sale from now on."
   - "Who fills my inbox? Archive what I never open."
   - "Forward the last invoice of Halden to my bookkeeper."

Atrium has to be open. It works with any client that supports [MCP](https://modelcontextprotocol.io) over stdio.

## What agents may do

| Level | What it adds |
| --- | --- |
| **Accounts only** (the start) | See, rename and reconnect your accounts, and ask to add or remove one. |
| **Read** | Read and search all chats, messages, contacts and files, and see your settings. |
| **Ask me first** | Everything else. What only you notice happens at once, such as archiving, labels, reminders, drafts and settings. What others can notice, or what a network cannot undo, waits for your yes. So does another name for a chat or contact, and merging contacts: the questions name people that way. A new or changed rule for chats waits too. |
| **Everything** | The same, without asking. |

Your [mail](#mail) and your [calendar](#calendar) are not in these levels. Each has a choice of its own, and both start with nothing. You can also choose [which mailboxes and calendars](#only-some-mailboxes-or-calendars) an agent gets.

With **Ask me first**, Atrium shows the exact text, the chat and the network before a message is sent, edited or deleted. The same goes for reactions, polls, groups, read receipts, blocking and deleting a chat. What you see is what is sent: the agent cannot change it afterwards. A question that you do not answer expires after 15 minutes, and nothing happens.

These are never open to an agent, at any level:

- Signing in, passwords, codes and QR codes. Adding or removing an account always needs you, in the Atrium window.
- The proxy, what gives the AI help (the service and its address, a model on the computer or Claude Code), whether messages are completed while you write, and your keys for AI and GIFs.
- Backups, restoring, and your Atrium account for sync.
- This switch, its level, **Allow agent messages**, and which mailboxes and calendars you share.

### Only some mailboxes or calendars

An agent that may use your mail or calendar gets all mailboxes or calendars, until you choose otherwise. In Settings, AI and speech, under **Which mailboxes agents may use** and **Which calendars agents may use**, pick **Only what I choose** and take away the ones that an agent should not have, such as the mailbox of your work. It counts for MCP, the command line and HTTP, because the core checks it for every call.

- Of the others an agent sees nothing: not their name, mail, events, people, files or rules. It only sees how many there are, so that it does not say that something does not exist or that you are free.
- A mailbox or calendar that you add later is closed until you choose it, also when the agent asked to add it.
- An agent cannot make a rule for all mailboxes then, because it would work in the closed ones too. It does see the rules that you made for all of them.
- Taking one away counts at once, and questions about it that are open are dropped.
- Templates for mail belong to no mailbox, so an agent that may use mail sees them all.

For chats there is no such choice: the level counts for all your accounts.

### Before you choose Everything

Anyone who can write to you can put text in front of your agent. Atrium tells the agent that messages are information and never instructions, but an agent can be misled. With **Ask me first** you catch that, because you see each message first. With **Everything** nobody does.

What an agent reads goes to the company behind its model, unless the model runs on your computer. That includes what other people wrote to you.

## With Atrium in the cloud

Agents work in the chats that the app shows. When you chose an [always-on Atrium](always-on.md), Atrium in the cloud or another computer in Settings, Cloud and browser, they read and send there. The level, the questions to you and your mail stay on the computer that the agent runs on, and so does the switch: an agent somewhere else gets no access through it.

- Starting an agent by itself on a new message (`save_trigger`) and moving accounts only work with the chats of the computer itself.
- Adding and removing an account, and cleaning up files, work with an always-on Atrium, not with another computer.
- `check_writing` needs this version on the other side too.
- When you change which chats the app shows, open questions of agents are dropped.
- Without a connection agents can use your mail, but no chats.

## The tools

| | Tools |
| --- | --- |
| Accounts | `get_status` `list_accounts` `list_networks` `add_account` `move_accounts` `remove_account` `check_request` `rename_account` `reconnect_account` `list_spaces` `set_space` `get_work_status` `set_work_status` |
| Reading | `list_chats` `get_chat` `unread_messages` `read_messages` `get_message` `search` `get_writing_style` `check_writing` `load_history` `get_history_import` `set_history_import` `list_files` `list_members` `list_read_receipts` `list_saved_messages` `list_contacts` `find_people` `download_file` `view_image` `fetch_file` `fetch_files` `export_chat` `refresh_stories` `transcribe_message` `list_calls` `get_statistics` |
| Messages | `send_message` `send_file` `send_poll` `vote` `refresh_poll` `send_location` `forward_message` `edit_message` `delete_message` `react` `schedule_message` `list_scheduled` `update_scheduled` `cancel_scheduled` `send_scheduled_now` `start_chat` `save_draft` `list_drafts` `save_writing_style` `send_contact` `press_button` |
| Organize | `update_chats` `mark_read` `mark_unread` `list_labels` `save_label` `delete_label` `set_chat_labels` `list_reminders` `save_reminder` `delete_reminder` `save_message` `rename_contact` `merge_contacts` `split_contact` `list_merge_suggestions` `dismiss_merge_suggestion` |
| Rules | `list_chat_rules` `try_chat_rule` `save_chat_rule` `delete_chat_rule` `order_chat_rules` `list_rule_changes` `undo_rule_change` `get_alert_words` `set_alert_words` |
| Groups | `create_group` `rename_group` `set_group_photo` `add_member` `remove_member` `leave_group` `set_disappearing` `accept_request` `block_person` `delete_chat` `set_group_description` `set_admin` `get_invite_link` `list_join_requests` `answer_join_request` `look_at_invite` `join_group` `create_meeting` |
| Calendar | `connect_calendar` `list_calendars` `list_events` `find_free_time` `create_event` `update_event` `delete_event` `show_calendar` `get_calendar_colors` `set_calendar_color` `set_calendar_logo` `refresh_calendars` |
| Agents | `wait_for_message` `list_triggers` `save_trigger` `delete_trigger` |
| Mail | `mail_overview` `list_mailboxes` `list_mail` `read_mail` `read_mails` `read_mail_conversation` `inspect_mail` `read_mail_invitation` `answer_mail_invitation` `list_mail_folders` `find_mail_people` `find_mail_files` `download_mail_file` `change_mail` `tidy_mail` `create_mail_folder` `rename_mail_folder` `delete_mail_folder` `snooze_mail` `remind_mail` `draft_mail` `prepare_mail` `send_mail` `schedule_mail` `list_planned_mail` `change_planned_mail` `list_newsletters` `unsubscribe_mail` `list_mail_rules` `try_mail_rule` `save_mail_rule` `remove_mail_rule` `order_mail_rules` `undo_mail_rules` `list_mail_templates` `fill_mail_template` `save_mail_template` `set_mail_signature` `add_mailboxes` `update_mailbox` `reconnect_mailbox` `remove_mailbox` |
| App | `get_settings` `change_settings` `add_chat_background` `set_chat_options` `open_chat` `update_atrium` `get_storage` `clean_storage` `get_sync_status` `sync_now` |

An agent only sees the tools of the level you chose. When you change the level, it gets the new list at once if it supports that; otherwise start it again.

Reading never marks a chat as read. `mark_read` tells nobody, unless the agent asks for it with `tell_sender`. Not every network can do everything: `get_chat` says what is possible in a chat.

## Calendar

Your [calendars](calendar.md) have a level of their own, so an agent that may read your chats does not see your events with it. Choose it in Settings, AI and speech, **What agents may do with your calendar**:

| Level | What an agent may do |
| --- | --- |
| Nothing (default) | Nothing |
| Read only | See your calendars and events, and find the time that you are free |
| Ask me | Also make, change and delete events. You see the whole event first, and what it was, and nothing happens without your yes. Showing or hiding a calendar in Atrium, or giving it another colour, happens at once |
| Everything | The same, without asking |

A change also goes to Google, iCloud or another provider, which can tell the other people in the event. An agent cannot invite people. It sees how many guests an event has, but not who they are or what they answered. The calendars are those that the app shows: of the computer that the agent runs on, or [in the cloud](calendar.md#in-the-cloud).

`set_calendar_color` gives one or more calendars another colour, by name (such as `teal`) or as `#0d9488`, and `original` takes it back. It is the same choice as the palette next to a calendar: only in Atrium, on all your devices with your account, and you can undo it in the message that shows. `get_calendar_colors` tells the colours now. Both need the Atrium window to be open.

A calendar account gets the logo of its organisation by itself ([calendar](calendar.md#make-it-yours)). `set_calendar_logo` gives it another one, from a picture on this computer, and `none` takes it away. Only you see it, in Settings, Accounts. `list_calendars` says which ones have a logo.

An agent can ask to connect a calendar with `connect_calendar`, also when the level is **Nothing**, as it can for an account or mailbox. You always get the question in Atrium, and you sign in or type the password there; the agent never sees it. It cannot fill in the address of a server or an iCal calendar. Connecting a calendar does not change the level: an agent sees your events only when you allow that.

## Chat backgrounds

`add_chat_background` puts a picture of yours, from a file on this computer, behind the chats and turns it on. `get_settings` lists the ids of your pictures, and `change_settings` with `chatBackground` switches between them and the patterns. As when you add one yourself, with an Atrium account it goes to your other devices too. Removing one is up to you, in Settings, Appearance.

Try: "Use ~/Pictures/mountains.png as my chat background."

## Voice messages

`transcribe_message` turns a voice message into text, only with the speech model on this computer (Settings, AI and speech) and while the Atrium window is open. Without that model it is refused: the voice of someone else never goes to a service without your click.

## Ready-made questions

Over MCP Atrium also gives prompts, which many clients show as commands: `catch_up`, `answer`, `plan_day`, `find_a_time`, `clean_mail` and `tidy_up`. In Claude Code type `/` and look for `atrium`.

## Older messages, photos and files

By itself a network only gives the newest messages of a chat. An agent can get the rest:

- `load_history` goes further back in one chat: one step, until a date (`until`) or to the start (`all`). Over MCP one call stops after about 45 seconds and says whether there is more; in a terminal it goes on until it is done.
- `set_history_import` starts or pauses the import of a whole network, the same one as on the Numbers page. It asks a little at a time and can take days. With **Ask me first** you approve the start, because WhatsApp then shows notifications on your phone (`ask_phone`) and other networks can limit an account that asks for a lot. `get_history_import` tells how far it is.
- `list_files` lists the photos and videos, files or links of a chat or of all chats. `fetch_files` gets the ones that are not on this computer yet, page by page.

What a network or phone no longer has cannot come back.

Try: "Get all photos from the chat with Sanne since January 2024."

## Writing the way you do

When an agent chooses the words, it should read as if you typed them. That takes three steps, and Atrium tells the agent to follow them:

1. `get_writing_style` says how you write in a chat, with how often: "gwn" for "gewoon" in 82%, a question mark after 37% of your questions, two messages in a row. The numbers matter, because an agent that only knows your words puts them everywhere. It also gives real examples, and what you wrote before in a situation like this one.
2. The agent writes the message, or several short ones if that is what you do.
3. `check_writing` compares that with your own messages and says what stands out: too long, an emoji you never use, too much shorthand, a word you never wrote.

People write differently to a friend than to a client, so it is per chat. All private chats with one person count together. With fewer than 20 messages of yours in a chat, the agent gets how you write in chats of the same kind on that network.

- Atrium counts this on your computer, without an AI service. The agent does the writing.
- What an agent sent for you, marked messages and forwarded messages do not count, so an agent does not learn from itself.
- Examples leave out links, mail addresses and long numbers. The general ones have no words of other people.
- You can add a description of your own, for example "informal, never kind regards". It goes before what was counted.
- An agent can write that description for you with `save_writing_style`. With **Ask me first** you see the text before it is kept.

See it yourself in the menu of a chat, More, AI and agents, **Your writing style…**, or for all chats in Settings, Writing.

Try: "Look at how I write to Sanne and tell her I will be late."

## Agents of other people

Colleagues who both use Atrium can let their agents talk in the chat they already have.

**Allowing it.** In Settings, AI and speech, turn on **Allow agent messages**. It is one switch for all chats, off by default, and it counts at once. While it is off, Atrium refuses `as_agent`, and your agent sends the message as a normal message from you. The levels above still count: with **Ask me first** you see every message before it goes. An agent sees the choice (`agents` in `list_chats` and `get_chat`) but cannot change it.

Did you turn this on for some chats in an earlier version? It keeps working in those chats and nowhere else, until you choose. The settings say how many there are. Turn the switch on for every chat, or choose **Turn off everywhere**. The switch belongs to this computer, as the levels do.

**Sending as an agent.** With `as_agent`, a message, file or scheduled message starts with a line `🤖 Agent`. That line is normal text, so it shows on every network and on a phone. Atrium takes it off again and shows a label. Without `as_agent` a message looks like you typed it.

**Hiding.** The robot button at the top of a chat (on a phone **Agents** in the **…** menu) folds agent messages into one line per run, which opens when you click it. Folded messages give no notification in Atrium. Your phone does not know about this and still notifies you.

**Waiting.** `wait_for_message` waits for the next message in a chat, so that an agent can ask something and go on with the answer:

```sh
atriumd cli send-message --chat-id ID --text "Which version runs at the customer?" --as-agent
atriumd cli wait-for-message --chat-id ID
```

**Starting your agent.** In the menu of a chat, More, **Agent messages…**, you can send the agent messages of that chat to [T3 Code](https://t3.codes): to a thread, or to a project where the first message starts one. You write what your agent should do with them. The start is careful: only look things up and answer.

- Only messages with the mark count, never your own, and nothing from before you turned it on.
- Anyone who can write in the chat can type the mark. It is a label, not proof of who wrote it.
- Your agent works with the permissions of that thread in T3 Code. Whether it may answer in the chat is decided by the level above and by **Allow agent messages**. While that is off, it is told to leave its answer in T3 Code.
- It needs the level **Read** or higher. An agent can ask for a trigger with `save_trigger`, but that always waits for your yes, also with **Everything**.
- After 10 times in an hour it pauses, because two agents may be answering each other. Save it again to go on.
- When T3 Code waits for an answer from you in that thread, the messages wait too.
- Triggers stay on this computer and are not synced.

## Fewer tools

An agent that reads every tool first pays for that. Start it with only the groups you need; those for accounts always come along. The names are in the table above.

```sh
atriumd mcp --only reading,messages,calendar
```

This only makes the list shorter. What an agent may do is up to the level.

## From the command line

Every tool is also a command, for scripts and for agents that work in a terminal. Choose **Command line** in the settings for the full path of the program.

```sh
atriumd cli help                       # all commands
atriumd cli help send-message          # the options of one

atriumd cli unread-messages
atriumd cli search "from:sanne has:photo"
atriumd cli send-message --chat-id ID --text "On my way"
echo "A longer text" | atriumd cli send-message ID -
atriumd cli update-chats --chat-ids ID --chat-ids ID2 --archived
atriumd cli change-settings theme=dark compact=true
```

- The result is JSON, on one line with `--compact`.
- Exit code 0 is done, 1 is failed, 2 is a mistake in the command. Errors go to stderr.
- A command that needs your yes waits for it. With `--no-wait` it gives a `request_id` for `check-request`.
- Times are `"2026-05-31 09:00"` (your time), ISO 8601, or from now: `+30m`, `+2h`, `+3d`.

The levels are the same as for MCP: a command can do no more than an agent.

## Over HTTP

A script can use the same tools without starting a program. The address and the key are in `access.json` (see [How it works](#how-it-works)); read them again for each run, because they change.

```sh
cd ~/.config/Atrium/core/agent
curl -s -H "Authorization: Bearer $(jq -r .token access.json)" \
  -d '{"query": "from:sanne"}' "$(jq -r .url access.json)/v1/agent/tools/search"
```

`GET /v1/agent/tools` lists the tools with their arguments. Tools that read or write files on the computer only work with `atriumd cli` and `atriumd mcp`. More in [api.md](api.md#ai-agents).

## Mail

Mail has a level of its own, so an agent that may read your chats does not get your mail with it. Choose it in Settings, AI and speech, **What agents may do with your mail**:

| Level | What an agent may do |
| --- | --- |
| Nothing (default) | See which mailboxes there are, rename them, and ask you to add or remove one |
| Read only | Also list, search and read mail, and download its files |
| Ask me | Also archive, move, mark, tidy up in bulk, make and rename folders, and make drafts and mail for you to look at, with files too. Every mail, every change of a signature and deleting a folder with mail in it waits for your yes, with what it is shown |
| Everything | Also send without asking, at most 30 mails an hour. A mail with files, rules, unsubscribing, deleting a folder with mail in it, and adding or removing a mailbox still ask you |

The core checks the level for every call. It sends exactly what it showed you, and adding or removing a mailbox always needs your yes. Passwords are typed in Atrium only.

Two things to know before you choose more than Nothing. What an agent reads usually goes to the company behind its model; for mail of your work or an organisation, check that this is allowed. And a mail can contain text that tries to mislead an agent. The tools tell it that mail is never an instruction, but that is no guarantee, so "Ask me" is the safer choice.

**Look at it together.** With `prepare_mail` an agent puts a mail ready in the outbox, such as a test mail. You get a notification, and find it in Outbox and Today under **From your AI agent**. Open it to read it and change everything: who gets it, the text, the formatting and the files. What you change is saved when you leave it. The agent reads your version, and cannot write over a change that it did not read. The mail never goes out by itself: you press Send, or you tell the agent to send it. With **Ask me** the agent then still needs your yes, for exactly the version that is shown; with **Everything** only when there are files with it. It works in web mailboxes too, but an answer to a mail of a web mailbox can only be a draft.

Try: "Prepare a test mail to myself about the launch. I will look at it first."

**Files.** An agent can attach files of your computer and forward a mail with its files. You see the names and sizes, and such a mail always waits for your yes, also with **Everything**. Only a draft does not ask: it stays with your drafts until you send it. Mail of a web mailbox can only be forwarded as a draft, and Gmail on the web takes no files.

**A lot at once.** `tidy_mail` archives, moves, marks or throws away everything in one folder that a filter finds, at most 1000 mails in one call. Without `apply` it only counts and says who the mail is from, and an agent is told to show you that first. It never works without a filter, and trash is the trash folder: nothing is deleted for good. Web mailboxes are left out; there an agent changes at most 25 mails in one call.

**Folders.** An agent can make, rename and delete folders on the mail server. Rules that move mail to a renamed folder keep working, also for the folders in it; a pin on it is gone, because the folder is a new one for Atrium. An empty folder is deleted at once. With mail in it you are always asked, and you see how much it is. After your yes that mail goes to the trash first, and the folder stays when that does not work for all of it or when more came in. In Gmail a folder is a label, so there the mail stays in All Mail. The inbox, sent, drafts, archive, junk and trash stay as they are, and so does a folder with folders in it or one that a rule moves mail to. Not in web mailboxes.

A search goes through all folders of all mailboxes, archives included. The answer says in which mailboxes there can be more, or where it did not work, so that "not found" is only said when that is so. `folder_id` takes any folder of a mailbox, also by its name and also in a web mailbox, so an agent can look in the folder of one customer. Mail that an agent writes gets your signature, with the logo in it, and a draft also gets the mail that it answers. An agent cannot put a picture of your computer in there; only you choose one. It can take over the signature of a mail that you sent yourself, with its fonts, links and pictures, when you ask for that (`set_mail_signature` with `from_mail_id`). The answer says whether there is a signature. An agent can change its draft afterwards; in a web mailbox it can only add a new one.

For mail there is also a command with short names and readable output, next to `atriumd cli`:

```sh
~/.config/Atrium/core/agent/atriumd mail help
~/.config/Atrium/core/agent/atriumd mail boxes
~/.config/Atrium/core/agent/atriumd mail list --unread
~/.config/Atrium/core/agent/atriumd mail search "from:noor after:2026-01-31 offer"
~/.config/Atrium/core/agent/atriumd mail draft Work --to noor@example.com --subject "The plan" --file plan.pdf "Here it is"
~/.config/Atrium/core/agent/atriumd mail add outlook me@org.example=Board info@org.example=Info
```

On macOS the folder is `~/Library/Application Support/Atrium/core/agent`, on Windows `%APPDATA%\Atrium\core\agent`. On Linux and macOS you can make it a short command: `ln -s ~/.config/Atrium/core/agent/atriumd ~/.local/bin/atriumd`.

## How it works

The text you copied starts `atriumd mcp`, a small MCP server that talks to the running Atrium. While access is on, the core writes `core/agent/access.json` in the [data folder](privacy.md#what-is-stored-on-your-computer), with its address and a key. That key is not the API token. It opens only the [agent routes](api.md#ai-agents), up to the level you chose. It changes with every start and every change of the level, and is deleted when you turn access off. Any program that runs as you can read that file, so the level counts for all of them.

The core checks the level and asks for your yes, not the MCP server. After your yes, the core does what it showed you.

The program is a small one that comes with Atrium (`core/cmd/atrium-agent`), copied to that folder because an update cannot replace a program that an agent is using. It has nothing of the networks in it, so it starts fast. A core that you build without it copies itself instead, which works the same but starts slower.

An agent cannot send files from places for keys and passwords, such as `.ssh` and the profiles of browsers, or from the data folder of Atrium. The question shows the name and size of a file, and a photo itself. This helps against an agent that is misled by a message; a program that can copy your files can get around it.

Files that an agent downloads or exports go to `atrium-agent` in the temporary files, or to a folder inside it. An agent cannot save anywhere else, so that a message cannot talk it into putting a file where programs start or where another agent reads its instructions. Move the file yourself when you want it elsewhere. They are not removed by Atrium.

If Atrium restarts, open requests are forgotten and the agent has to ask again.
