# Mail API

The mail part of the core API: mailboxes, reading, sending, and the functions around them. The rules for access, errors and the stream are those of [api.md](api.md). Times are Unix milliseconds. Everything here is about Microsoft, Gmail and IMAP mailboxes, unless it says that web mailboxes work too: those run in the page of their provider, and the core only knows their name and address, and the newest lines of their inbox. Those are in the lists, the overview and `mail.new` as messages with `web: true` and an id like `web:<mailbox>:<key>`. In a list they have no text, and a star only for Outlook. The text of Outlook on the web can be read too, see [Reading web mail](#reading-web-mail). `mark` and `move` (at most 25 at a time) do it in the page, so that the app has to be open. In Gmail on the web that is only `unread`, the archive and the trash.

A route that changes something and has nothing to give back answers `204`, or `{"ok": true}` for the routes from [Overview](#overview) on.

[Atrium in the browser](web.md) may use the routes for reading, sending and organizing with `web_mail` on (`PUT /v1/sync/options`). Adding, removing and signing in to mailboxes, a password in `PATCH /v1/mail/mailboxes/{id}`, `PUT /v1/mail/index`, and what the app reports about web mailboxes answer `403 only_on_computer` there.

| Error | When |
| --- | --- |
| `400 bad_request` | Something in the request is wrong. `message` says what, in words for a person. |
| `404 not_found` | It is not there (any more). The id of a message changes when it moves to another folder. |
| `409 conflict` | The mailbox is there already, or runs in its own page. |
| `409 not_opened` | Only with `peek=1`: the text of this web mail is not in memory. |
| `422 needs_password` | The server refused the password. |
| `503 offline` | The mailbox is not connected, or the page of a web mailbox did not answer. |

## Mailboxes

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /v1/mail/mailboxes` | | A list of `Mailbox`, in the order of the person |
| `POST /v1/mail/mailboxes` | `{provider, email, name?, sender?, username?, password?, imap?, smtp?, url?, session_of?}` | `Mailbox`. For `gmail` and `imap` it signs in first. |
| `GET /v1/mail/microsoft` | | `{client_id, own}`: the registration people sign in with. Empty when there is none. |
| `PUT /v1/mail/microsoft` | `{client_id}` | The same. Uses a registration of your own; empty is the one of Atrium again. |
| `POST /v1/mail/microsoft/sign-ins` | `{email, name?, sender?}` or `{mailbox_id}` | `{id, url, state}`. Open `url` in the browser of the person; the core waits ten minutes on a port of this computer. With `mailbox_id` it is a new sign-in for that mailbox. |
| `GET /v1/mail/microsoft/sign-ins/{id}` | | The same, with `state` `waiting`, `done` (and `mailbox`) or `failed` (and `error`) |
| `DELETE /v1/mail/microsoft/sign-ins/{id}` | | Stops waiting |
| `PATCH /v1/mail/mailboxes/{id}` | `{name?, sender?, color?, logo?, position?, group?, notify?, password?}` | `Mailbox` |
| `DELETE /v1/mail/mailboxes/{id}` | | Forgets the mailbox here, with its planned mail, rules and snoozes. On the server nothing changes. |
| `POST /v1/mail/mailboxes/{id}/reconnect` | | `Mailbox` |
| `PUT /v1/mail/mailboxes/{id}/unread` | `{unread}` | Only for a web mailbox: the count that its page shows |
| `PUT /v1/mail/mailboxes/{id}/recent` | `{tab, complete, messages: [{key, from, subject, snippet, date, unread, files?, starred?}]}` | Only for a web mailbox: the start of the inbox as its page shows it, newest first, at most 200. `tab` is `focused` or `other` when Outlook splits the inbox. `complete` says that there is no more, so what is missing is gone. |
| `PUT /v1/mail/mailboxes/{id}/photos` | `{photos: [{email, data}]}`, at most 100 | Only for a web mailbox: photos of people that its page loaded, in base64. Empty `data` says that this person has none. The core makes a small square of each. |
| `DELETE /v1/mail/mailboxes/{id}/recent` | | Forgets that, for when somebody signs out |
| `GET /v1/mail/mailboxes/{id}/folders` | | A list of `{id, mailbox_id, name, role?, unread, total}` |
| `POST /v1/mail/mailboxes/{id}/folders` | `{name, parent_id?}` | The new folder, inside `parent_id` or at the top. Not for web mailboxes. Agents have [their own route](#for-agents) |
| `GET /v1/mail/guess` | `email` | The provider and servers for an address, and in `app_password` the page about app passwords when the normal password does not work, with in `password_at` where on that page. `old` has the servers (`imap`, `smtp`) that some mailboxes of the provider are still on, with the normal password |

- `provider` is `microsoft`, `gmail`, `imap`, `outlook`, `outlook-live`, `gmail-web` or `owa`. `kind` is `web` for the last four and `imap` for the others.
- `name` is what the person sees. `sender` is the name that others see on a mail, empty for only the address; a web mailbox has none.
- `group` is the name of the group that the mailbox is in, at most 60 characters; empty takes it out. A group is there as long as a mailbox is in it, so to rename one, change it for each of its mailboxes. The list keeps the mailboxes of a group together, where the first of them is, and `position` counts in that order.
- `logo` in a change is a PNG, JPEG or GIF of at most 5 MB in base64, or empty to take it away. In a `Mailbox` it is a small square PNG as a data address. It syncs to the other computers of the Atrium account. `logo_dark` is the same for dark themes; without it `logo` is good there too. A new mailbox gets its logo a little later, with a `mail.mailbox` event, when the site of its domain has one.
- A server is `{host, port, security}`, with `tls`, `starttls`, or `none` for a server on this computer.
- `state` is `connecting`, `connected`, `needs_password`, `offline` or `web`; `error` says why.
- `role` of a folder is `inbox`, `sent`, `drafts`, `archive`, `junk` or `trash`.
- `name` of a folder inside another one is its whole path, with ` / ` in between.
- `unread` of the inbox leaves out snoozed mail and counts mail that came back. `page_unread` is what the page of a web mailbox counts, which knows nothing of snoozing; it is 0 for other mailboxes.

## Messages

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /v1/mail/messages` | `mailbox, folder, role, q, unread=1, starred=1, files=1, before, before_id, limit` | `{messages, more}`, newest first, only what is on this computer |
| `POST /v1/mail/refresh` | the same query, also `check=1` | Gets what is new from the server |
| `POST /v1/mail/older` | the same query | `{added}`: one more batch of older mail |
| `POST /v1/mail/search` | the same query, with `q` | Lets the servers search too, then answers like the list, with `not_searched`: `[{mailbox_id, name, error}]` for the mailboxes where that did not work |
| `GET /v1/mail/index` | | `{enabled, mailboxes: [{mailbox_id, name, done, messages, ready, total}]}`: how far each mailbox can be searched on this computer. Of `ready` messages the text is there. With `web: true` it is Outlook on the web: only the lines of its lists are there, and the numbers count the mail in its folders. A message that a search found there has a `folder`, such as `Inbox > Clients > Ann`. |
| `PUT /v1/mail/index` | `{enabled}` | The same. Off stops getting more; what is there stays. |
| `GET /v1/mail/messages/{id}` | `peek=1` | The message with `text`, `has_html`, `attachments`, `remote_images`, and `junk` when it is in the junk folder. It counts as opened, not as read. With `peek=1`, for loading ahead, it does not count as opened. Also for [web mail](#reading-web-mail). |
| `GET /v1/mail/messages/{id}/frame` | `token` (media token), `images=1`, `dark` | The HTML as a page for a frame, without scripts and connections. `dark` is the color of a dark page, such as `0f1115`: the colors of the mail are then made dark too |
| `GET /v1/mail/messages/{id}/edit` | | `{html}`: the mail for an editor, to go on with a draft or to quote it |
| `GET /v1/mail/messages/{id}/files/{part}` | `token` (media token) | A file |
| `POST /v1/mail/messages/{id}/pictures` | | The message, with the pictures inside it from the page of its web mailbox, see [web mail](#reading-web-mail) |
| `POST /v1/mail/mark` | `{ids, unread?, starred?}` | |
| `POST /v1/mail/move` | `{ids, role?, folder_id?}` | `role` is `archive`, `trash`, `junk` or `inbox`. For Outlook on the web also a `folder_id`, which is the path of the folder, such as `Inbox > Clients > Ann`. |
| `POST /v1/mail/send` | `Outgoing`, `reply_all?` | For a web mailbox the app does it in the page, see [web mail](#reading-web-mail) |
| `POST /v1/mail/drafts` | `Outgoing`, `reply_all?` | The same |
| `POST /v1/mail/jobs/{id}` | `{data}` or `{error}`, at most 44 MB | The answer of the app to a `mail.job`, see [web mail](#reading-web-mail) |
| `POST /v1/mail/jobs/{id}/take` | | The app calls this right before it does a `send`. An error means that the core gave up on that job already: do not send it. A `send` that nobody takes within 30 seconds fails with `offline`, and nothing was sent |
| `POST /v1/mail/mailboxes/{id}/warm` | | Somebody writes a mail from this web mailbox: the app gets its page ready. Does nothing for other mailboxes |

- Without `folder` and `role` the list is the inbox. With `role` and no `mailbox` it is that folder of all mailboxes together, also those of Outlook on the web, and `refresh` reads all of them again. With `q` it looks everywhere except in junk and trash.
- `files=1` limits the current list or search to mail with attachments. It keeps the same mailbox and folder scope and applies before pagination.
- For one Outlook web mailbox, `refresh` with `check=1` waits for the page to check both parts of the inbox even when no mail is unread. With a `folder` it checks that folder again even if Atrium just read it.
- `q` can have the filters `from:`, `to:`, `subject:`, `after:`, `before:` (days, as `2026-01-31`) and `has:file`, and words in double quotes that belong together. The Dutch and German names work too. What is no filter is text.
- For the next page give `before` (the `date`) and `before_id` (the `id`) of the last message. The place of that message in the list counts, so keep the order of the answer and do not sort by `date`.
- `bcc` is only there in your own mail and drafts, when the server knows it.
- New in a message: `list` (from a mailing list or newsletter), `snoozed_until`, and `returned_at` for mail that came back from a snooze.
- `Outgoing` is `{mailbox_id, to, cc, bcc, subject, text, html?, reply_to_id?, forward_id?, draft_id?, files?, remind_days?}`. `draft_id` is the draft that this goes on with: without `reply_to_id` the mail stays in the conversation of that draft. People are `{name?, email}`, files `{name, type, data}` in base64, at most 25 MB together. `remind_days` starts a [reminder](#waiting-for-an-answer) once it is sent; not for web mailboxes.
- `html` is the mail with formatting. The core cleans it as it does with mail that comes in, and sends pictures in a `data:` address as parts of the mail. `text` is what people see whose program shows no formatting; left out it is made from `html`. From an agent `html` is dropped, because a person approves the text.
- In the `html` of `/edit` the pictures of the mail are `data:` addresses. A picture on the internet is an empty one with its address in `data-later-src`, so nothing is asked of the sender. Give it back that way: the core puts the address back.

### Reading web mail

Mail of Outlook on the web can be read with the same routes: `GET /messages/{id}`, `/frame`, `/conversation` and `/insight`. The core asks the app for the whole conversation in one `mail.job`. The text is kept in memory only, of the last 60 conversations, and is asked again when newer mail comes in the conversation. Mail of Gmail on the web answers `409 conflict`: that is read in its page.

- The id of the newest message is that of the conversation, `web:<mailbox>:<key>`. The others have `~` and 16 hexadecimal digits after it. `mark` and `move` always change the whole conversation, whichever id is given, at most 25 messages at a time.
- With `peek=1` nothing happens in the page. When the text is not in memory the answer is `409 not_opened`.
- After `move` the core remembers where a message went, in memory only, so `role: "inbox"` can bring it back.
- `hidden_pictures` is true when there are pictures inside the mail that are not here. `POST /messages/{id}/pictures` gets them from the page, once for each conversation; they are kept in memory with the text, at most 12 MB, and are then in `/frame`. It stays true for what the page did not show.
- `attachments` has names and sizes. `/files/{part}` gets the file from the page each time, at most 30 MB. It answers `400` when the conversation has two files with that name. `/invite` answers `404`.
- A sender without a mail address, which happens inside an organisation, has only a `name`.
- The list with `mailbox` and `folder` (the path) gives the lines of a folder that were read before. `refresh` with the same query returns at once and reads the top again; `mail.changed` tells when that is done. For a folder that was never read, such as the trash, it waits until it is. It also waits when the mailbox counts unread mail and none of it is in the inbox here: then the page is read right away, also for Gmail on the web.
- The event of a job names the files of a mail without their data. The app gets each with `GET /v1/mail/jobs/{id}/files/{n}`, which gives `{name, type, data}` until the job is done.
- `send` and `drafts` write in the page, with the formatting of `html` and at most 10 `files`. With a `reply_to_id` the page fills in the people and the subject. A `forward_id` sends that mail on: the page takes its files along. `send` then needs `to` and `cc` as the person saw them, and refuses when the page has others.

These kinds of `mail.job` have an answer of their own:

| Job | `data` |
| --- | --- |
| `{action: "read", key, near?, whole: true}` | `{subject, parts: [{id, from: {name, email}, to, cc, date, subject, snippet, html, text, draft, unread, files: [{name, type, size}]}]}`, the oldest first |
| `{action: "recent"}` | `{parts: [{tab, complete, messages}]}`, the start of the inbox as in `PUT /recent` |
| `{action: "list", path, limit, check: true}` | `{messages, complete}`, up to 100 conversations from a folder that someone is waiting for |
| `{action: "archive", keys: [{key, near?}]}`, also `trash`, `seen` and `unread` | `{done: [key], left: [key], error?}`. What is left without an error is asked again in a next job. A single message comes with `key` instead of `keys`. |
| `{action: "star", keys}`, also `unstar` | The same. The flag of Outlook. |
| `{action: "move", keys, to}`, or `folder`: `inbox` or `junk`, instead of `to` | The same. `to` is the whole path of the folder. |
| `{action: "pictures", key, near?}` | `{pictures: [{cid, type, data}]}`, in base64 |
| `{action: "file", key, name, near?}` | `{name, type, data}`, in base64 |
| `{action: "warm"}` | Nothing. The page of the mailbox opens out of sight, and nobody waits for the answer. |

`near` says where a message was seen: `{text?, folder?, path?, subject?, tab?}`. `tab` is the part of the inbox, `focused` or `other`, when Outlook has two.

## Overview

`GET /v1/mail/overview` answers "what needs me today" over all mailboxes, from what is on this computer:

```json
{
  "at": 1798000000000,
  "unread": {"total": 12, "mailboxes": [{"mailbox_id": "m1", "name": "Work", "kind": "imap", "unread": 12}], "messages": [], "lists": 7},
  "waiting": {"due": [], "open": 2},
  "planned": [],
  "snoozed": {"today": [], "total": 3},
  "today": {"received": 31, "sent": 4, "starred": 5},
  "trouble": [{"mailbox_id": "m1", "outbox_id": "o1", "text": "“Offer”: The mail server refused this mail"}]
}
```

`unread.messages` are the newest 15 from people; `lists` counts the unread mail of mailing lists. `waiting.due` are `FollowUp`s whose time passed, `planned` is the outbox. `trouble` has mailboxes with an error, and mail that is `failed` or `unsure`.

## Send later and the outbox

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /v1/mail/outbox` | | A list of `Planned`, the first to go first |
| `POST /v1/mail/outbox` | `Outgoing` with `send_at` | `Planned`. A time that passed, or 0, is now. At most two years ahead, 200 mails. |
| `GET /v1/mail/outbox/{id}` | | `Planned` |
| `PATCH /v1/mail/outbox/{id}` | `{send_at?, mail?, keep_files?, rev?}` | `Planned` |
| `DELETE /v1/mail/outbox/{id}` | `draft=1` keeps it with the drafts | |
| `POST /v1/mail/outbox/{id}/send` | `rev=` only sends that version | Sends it now and waits for the result |

`Planned` is `{id, mailbox_id, state, send_at, created_at, error?, mail, files: [{name, type, size}], rev}`. `mail` is an `Outgoing` without files; the list and `mail.outbox` leave out `html`.

| `state` | Meaning |
| --- | --- |
| `waiting` | Goes out at `send_at`. With an `error` it did not work yet and is tried again, for three days. |
| `review` | An agent prepared it. `send_at` is 0 and it can still lack a receiver. It goes out only with `/send` or a `send_at`. |
| `sending` | Being sent right now. It cannot be changed. |
| `failed` | Refused by the server, or the password is wrong. It stays until a person does something. |
| `unsure` | The connection or the program stopped while it was being sent. It is **never** sent again by itself. |

- An `unsure` mail goes away by itself when its copy turns up in the sent mail. Otherwise the person decides: send, a new time, or cancel.
- `mail` in a `PATCH` replaces the whole mail. `keep_files` are the places (from 0) of the stored files that stay, all when it is left out; files in `mail` come after them. A new `send_at` makes a `failed` or `unsure` mail wait again.
- `rev` refuses the change when the mail is not that version any more.
- What a mail answers and the files it forwards are looked up when it is planned, so the original can move in the meantime.
- Atrium has to be open at `send_at`. Otherwise the mail goes out at the next start.
- Web mailboxes work too: the app gets a `mail.job` with the action `send`.

A `send_at` a few seconds ahead is an "undo send".

## Snooze

| Route | Body | Answer |
| --- | --- | --- |
| `POST /v1/mail/snooze` | `{ids, until}` | Only for mail in an inbox. `until` 0 or left out puts it back now. |
| `GET /v1/mail/snoozed` | | A list of messages with `snoozed_until`, the first to come back first |

A snoozed mail is not in the inbox; a search does find it. At its time it is on top and unread, and there is a `mail.new` with `returned: true`. Only Atrium knows about this: on the server the mail stays where it is, and read. It is remembered by Message-ID, so it survives a new sync. Moving the mail to another folder ends it.

In a web mailbox this works for the newest mail in the inbox, which the core knows from its list. The whole conversation is snoozed, by its key, and a newer mail in it ends the snooze. When mail that came back is marked as read and the page has it as read already, there is no `mail.job`.

## Waiting for an answer

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/mail/followups` | | A list of `FollowUp`, the first due first |
| `POST /v1/mail/followups` | `{message_id, days}` | `FollowUp`. `message_id` is the `id` of a sent mail, `days` 1 to 365. |
| `PATCH /v1/mail/followups/{id}` | `{days}` | So many days from now |
| `DELETE /v1/mail/followups/{id}` | | |

`FollowUp` is `{id, mailbox_id, subject, people, sent_at, due, state, answer_id?}`; `state` is `waiting` or `due`. It ends when an answer comes in: a mail that refers to it in In-Reply-To or References, from anyone, or a "Re:" with the same subject from one of `people`. An automatic answer such as an out of office does not count. Before it becomes `due`, the server is asked for an answer in the inbox and archive; while the mailbox is offline it waits for that, at most a day.

## Rules

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/mail/rules` | | A list of `Rule`, in the order in which they work |
| `POST /v1/mail/rules` | `Rule` without `id` | `Rule`, at the end of the list |
| `PUT /v1/mail/rules/{id}` | `Rule` | Replaces it |
| `DELETE /v1/mail/rules/{id}` | | |
| `PUT /v1/mail/rules/order` | `{ids}` | |
| `POST /v1/mail/rules/try` | `Rule` | `{checked, hits, unknown, messages}`: what it would hit in the inbox now. Changes nothing. |
| `GET /v1/mail/rules/log` | | The last 200 things that rules did, newest first |
| `POST /v1/mail/rules/undo` | `{log: [n]}` or `{rule_id}` | `{undone}` |

```json
{
  "name": "Shops", "mailbox_id": "", "enabled": true, "stop": false,
  "when": {"from": ["shop", "store"], "to": [], "subject": [], "text": [], "has_files": false, "list": true},
  "then": {"move": "archive", "folder_id": "", "read": true, "star": false, "notify": "never"}
}
```

- Every condition that is there has to match; of a list of words one is enough. Capitals do not matter. `from` and `to` look in names and addresses, `to` also in cc.
- `move` is `archive` or `trash`; `folder_id` is a folder of the mailbox of the rule. Nothing is ever deleted for good. `notify` is `never`, `always` (also when the mailbox is silent) or empty.
- An empty `mailbox_id` is all Gmail and IMAP mailboxes. `enabled` is true when it is left out.
- Rules run on new mail in an inbox, not on what was there before. All rules that match work, in order; the first one that moves decides where to. `stop` leaves out the rules after it.
- Mail that a person puts back in the inbox, also with undo, is left alone.
- In a dry run, `unknown` is mail whose text is not on this computer, so that a condition on `text` could not be checked. It looks at the newest 5,000.
- A line of the log is `{n, at, rule_id, rule_name, mailbox_id, mail: {subject, from, date}, did: {from?, to?, read?, star?, notify?}, error?, undone}`. `from` and `to` are folder ids.

## Newsletters and unsubscribing

| Route | Body or query | Answer |
| --- | --- | --- |
| `GET /v1/mail/newsletters` | `mailbox` | A list, the busiest first |
| `GET /v1/mail/messages/{id}/unsubscribe` | | `Leaving`: how it would go. Sends nothing. |
| `POST /v1/mail/messages/{id}/unsubscribe` | | `Leaving`: how it went |

A newsletter is `{mailbox_id, key, from, list_id?, count, unread, read, opened, first, last, message_id, way?, left_at?, since?}`. `opened` was opened in Atrium, `read` is read or marked as read anywhere. `message_id` is the newest message, to unsubscribe with. `since` counts mail that came more than two days after unsubscribing (`left_at`).

`Leaving` is `{message_id, mailbox_id, from, way, to, url?, done, problem?}`.

| `way` | What happens |
| --- | --- |
| `one_click` | One request as in RFC 8058 |
| `mail` | A mail to the address of the list, from this mailbox |
| `web` | Nothing. The person opens `url`; `done` is false. |

Only call the `POST` when the person asks for it. One click is only used when the address is https, the own mail server says in Authentication-Results that the DKIM signature is good, and that signature covers both List-Unsubscribe headers. The request has no cookies and never goes to a private or local address, also not after a redirect. Otherwise it takes the next way, and `problem` says why.

Which server is "the own" follows from the mail itself: the name at the top of nearly all mail in the inbox. With fewer than five such mails nothing is trusted yet.

When a SOCKS proxy is set, the proxy looks up the name of the server. A name that only the proxy resolves to a private address is then not noticed.

## One message

`GET /v1/mail/messages/{id}/insight` says what stands out. It is worked out on this computer and asks nobody. For a web mailbox that opens the mail in its page; with `peek=1` it does not, and then there is only a `code`, from the subject and the first words.

```json
{
  "code": {"text": "482913"},
  "trackers": [{"name": "Mailchimp", "host": "shop.us1.list-manage.com", "count": 1}],
  "warnings": [{"kind": "reply_to", "level": "info", "text": "Your answer goes to ..."}],
  "received": 12, "sent": 3,
  "list": {"way": "one_click", "to": "shop.example"},
  "verified": true
}
```

- `code` is a code to sign in or confirm with, ready to copy.
- `level` is `info` (good to know) or `caution` (look twice). `text` is for a person. No warnings is no proof that a mail is safe.
- `kind` is `known_name` (the name of somebody known, another address), `name_address` (the name is another address), `reply_to`, `link` (a link shows another site than it opens), `sender_failed` (DMARC failed), `lookalike` or `first` (the first mail from this address on this computer).
- `received` and `sent` count earlier mail with the sender. `verified` is left out when it is unknown.
- `list.way` is what the list offers. Whether one click can be trusted is checked when it is used.

`GET /v1/mail/messages/{id}/conversation` gives all messages of the conversation, oldest first, over the inbox, sent mail, archive and other folders. They are messages without text, with `role` (of the folder) and `mine`. With `server=1` it first gets missing parts from the server; that can take a few seconds.

## Invitations

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/mail/messages/{id}/invite` | | `Invite`. It changes nothing and asks nobody. `404` when there is no calendar file in the message, `400` when it cannot be read. |
| `POST /v1/mail/messages/{id}/invite` | `{answer, lang?, again?}` | `Invite`. Sends the answer `yes`, `maybe` or `no` to the organiser. |

```json
{
  "message_id": "e1", "mailbox_id": "m1", "part": "2", "kind": "invitation",
  "title": "Planning", "place": "Room 3", "start": 1798534800000, "end": 1798540200000,
  "repeats": {"every": "week", "interval": 1, "days": ["TU"], "until": "2027-03-30"},
  "organizer": {"name": "Noor", "email": "noor@example.com"}, "guests": 4,
  "link": "https://meet.example.com/x", "host": "meet.example.com",
  "can_answer": true, "from": "me@example.com",
  "answer": {"said": "yes", "at": 1798000000000, "state": "sent"}
}
```

- Everything in it was written by the sender. The file is at most 512 kB.
- `kind` is `invitation`, `change`, `cancelled`, `answer` or `proposal` (of a guest: see `who` and `said`), or `event` when nobody asks anything.
- An event of whole days has `day` and `last_day` (`"2026-12-24"`, both included) in place of `start` and `end`. `floating` is a time without a time zone; `unknown_zone` is the name of a zone that Atrium does not know. Both are read as the time of this computer.
- `repeats.every` is `day`, `week`, `month`, `year` or `other`. For a month, `nth` with `days` is "the first Tuesday" (-1 is the last), `month_day` a day. `except` counts the times that are left out. `one_of_series` says that it is about one time of an event that repeats.
- `link` is always https, and `host` what it really opens.
- `warning` is there when the organiser is not the sender of the mail. `why_not` says why an answer is not possible.
- An answer is a mail with an iTIP `REPLY` (RFC 5546, 6047), with the own guest only. Only call the `POST` when the person asks for it. The same answer to the same version goes out once; asking again gives the `Invite` and sends nothing. `lang` (`en`, `nl`, `de`, `fr` or `es`) is for the words in that mail.
- `answer.state` is `sending`, `sent` or `unsure`: the connection or the program stopped while it was being sent, and the `POST` said `409 maybe_sent`. It is never sent again by itself; `again: true` does it, for a person who looked in the sent mail. `older` says that the event changed after the answer.

## People and files

| Route | Query | Answer |
| --- | --- | --- |
| `GET /v1/mail/people` | `q, limit` | Suggestions: `{name, email, received, sent, last}`, ranked by how often and how recent. Every word of `q` has to start a word of the name or address. |
| `GET /v1/mail/people/{email}` | | `{name, email, received, sent, first, last, unread, mailboxes, files, messages}`. `messages` are the newest 20, `files` the newest 50. |
| `POST /v1/mail/logos` | body `{domains}`, at most 200 | `{sites, logos}`. `sites` gives the site of each mail domain, without those where everybody can have an address; `logos` is a list of `{site, logo, logo_dark?}` with what is here already. The core looks for the others on the sites themselves, and each that it finds follows with a `mail.logo` event. |
| `POST /v1/mail/photos` | body `{emails}`, at most 200 | `{photos: [{email, photo}]}`: the photos out of Microsoft 365 that are here, as data addresses. Others follow with a `mail.photo` event when the page of a web mailbox shows that person. |
| `POST /v1/mail/unread` | body `{ids}`, of which it takes the first 500 | `{ids}`: those that are still there and unread. A mail that was moved has another id, so it is not among them. For notifications that can go. |
| `GET /v1/mail/files` | `q, kind, from, mailbox, after, until, before, before_id, limit` | `{files, more}`, newest first |

- A file is `{message_id, mailbox_id, part, name, type, kind, size, subject, from, date}`. Get it with `/v1/mail/messages/{message_id}/files/{part}`.
- `kind` is `pdf`, `image`, `document`, `spreadsheet`, `presentation`, `archive`, `audio`, `video`, `calendar` or `other`.
- `after` and `until` are times. For the next page give `before` (the `date`) and `before_id` (the `message_id`) of the last file.
- All of this covers what is on this computer, not older mail that is only on the server.

## Signatures and templates

| Route | Body | Answer |
| --- | --- | --- |
| `GET /v1/mail/mailboxes/{id}/signature` | | `{text, full, picture?, formatted?, html?, rich, editable, signs}`, empty for none |
| `PUT /v1/mail/mailboxes/{id}/signature` | `{text?, picture?, formatted?}` or `{html}` | the same |
| `POST /v1/mail/mailboxes/{id}/signature/sent` | | the same, after taking over the signature of the newest sent mail that has one. Also for Outlook on the web, not for Gmail there |
| `GET /v1/mail/mailboxes/{id}/signature/frame` | | How a signature with formatting looks, as HTML for a frame |
| `GET /v1/mail/templates` | | A list of `{id, name, subject, text}` |
| `POST /v1/mail/templates` | `{name, subject, text}` | The template |
| `PUT /v1/mail/templates/{id}` | the same | The template |
| `DELETE /v1/mail/templates/{id}` | | |
| `POST /v1/mail/templates/{id}/fill` | `{mailbox_id?, to?, lang?}` | `{subject, text, missing?}` |

`picture` is `{name, type, width, data}`: a PNG, JPEG or GIF of at most 700 kB in base64, and the width in pixels as it is shown. Left out it stays, `null` takes it away. `full` is the text with the line `[image: name]` where the picture goes. A mail with that line is sent with the picture in it, and without the line it goes without.

With `formatted` the signature has formatting and pictures of its own, and `text` is what it says. In a mail where that text is unchanged, the formatted one goes in its place. `formatted: false`, another text or a picture takes the formatting away. `html` is that signature for an editor. `rich: true` says that this core takes `html` in an `Outgoing`, and `editable: true` that it takes `html` here. That goes alone: the core cleans it, makes `text` from it, and refuses more than 2 MB or a picture that is not a PNG, JPEG or GIF of at most 700 kB. Nothing in it is no signature.

In a web mailbox the page puts its own signature under a mail. `signs: true` says that this core can send the one in `html` in its place: give `signed: true` in the `Outgoing`, with the signature in `<div id="Signature">`. Without that part the mail goes out without one. `sign_edited: true` says that the person changed it for this mail; else the one of the page stays when it is the same.

The core does not add a signature by itself: put `full` in the text of the mail. Only the routes for agents add it. They answer with the name of the picture alone and refuse to change it.

The fields are `{first name}`, `{last name}`, `{name}`, `{email}`, `{date}`, `{day}`, `{time}`, `{my name}` and `{my email}`, also as `{voornaam}`, `{achternaam}`, `{naam}`, `{datum}`, `{dag}`, `{tijd}` and `{mijn naam}`, or in German as `{Vorname}`, `{Nachname}`, `{Datum}`, `{Tag}`, `{Uhrzeit}` and `{mein Name}`. `lang` is `en`, `nl`, `de`, `fr` or `es`. A field that nothing is known for stays in the text and is in `missing`.

## Events

| Event | Data |
| --- | --- |
| `mail.mailbox` | `Mailbox` |
| `mail.removed` | `{id}` |
| `mail.changed` | `{mailbox_id, folder_id}`: load the list again |
| `mail.new` | `{mailbox_id, notify, messages, returned?}`. Rules decide about `notify` too, so one batch can come as two events. |
| `mail.job` | Something to do in the page of a web mailbox |
| `mail.outbox` | `Planned`, or `{id, mailbox_id, state}` with `sent` or `cancelled` when it is gone |
| `mail.followup` | `FollowUp`; `state` can also be `answered` (with `answer_id`) or `removed` |
| `mail.logo` | `{site, logo, logo_dark?}`: the logo of a sender was found |
| `mail.photo` | `{email, photo}`: the photo of a sender came or changed; empty when it is gone |
| `mail.rules` | `{}`: the rules or their log changed |

## For agents

An agent uses the same functions under `/v1/agent/mail`, with its own key; see [ai-agents.md](ai-agents.md). The level that the person chose counts for every call, and an agent cannot change it. Below the level a route answers `403 not_allowed`.

| Level | Routes |
| --- | --- |
| Any, also off | `GET /mailboxes` (with `allowed`: the level), `PATCH /mailboxes/{id}` (`sender` from `ask`), `POST /mailboxes/{id}/reconnect`, `POST /requests` (`mail_add`, `mail_remove`) |
| `read` | `GET /mailboxes/{id}/folders`, `/messages`, `/messages/{id}`, `/messages/{id}/insight`, `/messages/{id}/conversation`, `/messages/{id}/invite`, `/messages/{id}/file` (`name=`), `/overview`, `/outbox`, `/snoozed`, `/followups`, `/rules`, `/rules/log`, `/newsletters`, `/people`, `/people/{email}`, `/files`, `/templates`, `/mailboxes/{id}/signature`; `POST /rules/try`, `/templates/{id}/fill` |
| `ask` | `POST /change` (`{ids, change, folder_id?}`), `/tidy`, `/drafts`, `/prepared` (`Outgoing` with `reply_all?` and `quote?`: a mail in the outbox with the state `review`), `/mailboxes/{id}/folders` (`{name, parent_id?}`, also by name), `/snooze`, `/followups`, `/rules/undo`, `/templates`; `PATCH /mailboxes/{id}/folders/{folder}` (`{name}`; gives the folder, with another id); `PATCH /prepared/{id}` (`Outgoing` with the `rev` that was read; what is empty stays, and another `rev` is refused); `PATCH` and `DELETE /followups/{id}`; `PUT` and `DELETE /templates/{id}`; `PUT /rules/order` (`{ids}`); `DELETE /outbox/{id}` (always keeps it with the drafts) |
| `ask`, with a question | `POST /send`, `POST /messages/{id}/invite` (`{answer, lang?}`), `POST /outbox` (`Outgoing` with `send_at`), `PATCH /outbox/{id}` (`{send_at}`; without it the mail goes now), `PUT /mailboxes/{id}/signature`. At level `full` these work at once, at most 30 an hour; sending an `unsure` mail again, and a mail with files, always ask. |
| `ask`, always with a question | `POST /rules`, `DELETE /rules/{id}`, `POST /messages/{id}/unsubscribe`, `DELETE /mailboxes/{id}/folders/{folder}` (an empty folder goes at once: `{status: "removed", name}`) |

A question is an `agent.request`. The person answers with `POST /v1/agent-requests/{id}`, and `accepted` makes the core do exactly what it stored:

| `action` | What to show |
| --- | --- |
| `mail_signature` | `signature`: `{text, was?, pictures?}`. At `ask` only; what is stored is what was shown. |
| `mail_send` | `mail`; `signed` is the signature that a web mailbox can still put under it; `send_at` when it is for later; `outbox_id` when it changes a planned mail. `mail_files` (`[{name, type, size}]`) are the files that go along. When that mail changed in the meantime the request fails. |
| `mail_rule` | `rule` (with an `id`: a change) and `rule_hits`, how much mail in the inbox it would hit now |
| `mail_rule_remove` | `rule` |
| `mail_unsubscribe` | `unsubscribe`: a `Leaving`. Only the `way` that was shown is used. When the way is `web` there is no question: the agent gets the `url` for the person. |
| `mail_invite` | `invite` and `answer`. It goes to `invite.organizer`. |
| `mail_folder_remove` | `folder`: `{folder_id, name, total, stays?}`. The mail in it goes to the trash; with `stays` (Gmail) it stays in All Mail. With more mail than `total` the request fails. |
| `mail_add`, `mail_remove` | `mailboxes` or `mailbox_id` |

`/send`, `/outbox` and `/drafts` take `files` (`[{name, type, data}]`, base64, 25 MB together) and `forward_id`. The text of the forwarded mail then comes below `text`, and its files go along; without a `subject` it gets the one of that mail with `Fwd:`. A mail of a web mailbox can only be forwarded with `/drafts`.

Ids of web mailboxes look like `web:<mailbox>:<key>` and work in the list, reading, `change` and `/drafts`; not in the functions from [Overview](#overview) on.

- `GET /messages/{id}` for Outlook on the web gives the whole conversation at once: `{id, mailbox_id, web, subject, from, date, date_text, unread, folder?, text, mails, attachments?, hidden_pictures?}`. `text` has all mails, the oldest first, with a line above each that says who wrote it and when. `mails` is `[{id, from, to?, cc?, date?, unread?, files?}]`, where `files` are names. With an `id` from `mails` it gives that one. Of a long conversation the oldest text is left out after 100,000 bytes. Gmail on the web gives what its page shows: `subject`, `from`, `date_text` and `text`.
- `GET /messages/{id}/file?name=` gives one file. `name` can be left out when there is only one. In Outlook on the web it looks in the whole conversation.
- `POST /tidy` changes what a filter finds in one folder: `{change, apply?, mailbox_id?, folder?, folder_id?, query?, unread?, starred?, to_folder_id?}`, with the words of a search in `query`. Without `apply` nothing changes. It gives `{count, more?, unread, starred, newest?, oldest?, senders: [{name?, email, count}], examples: [{id, from, subject, date}], applied, partly_searched?, not_included?}`, for at most 1000 mails. `apply` needs a filter. Not for web mailboxes, which are named in `not_included`.
- `POST /change` takes at most 25 messages of web mailboxes. When it does not work for all, the error says how many are done.

- `GET /messages` with `q` looks further when nothing is known here, or with `server=1`: on the mail servers and in the pages of web mailboxes. With `role` it lists that folder, also in web mailboxes. `not_searched` (`[{mailbox_id?, name, error}]`) has the mailboxes where that did not work.
- `POST /drafts` with `reply_to_id` and without people fills in who the answer is for; `reply_all` adds the others. In a web mailbox the page does that, so there `to`, `cc`, `bcc` and `subject` have to be empty. The answer is `{status, to}`.

The MCP tools and `atriumd mail` use these routes, so they can do exactly the same. `atriumd mail help` lists the commands.
