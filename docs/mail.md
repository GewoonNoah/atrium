# Mail

Atrium shows your mail next to your chats. There are two kinds of mailbox, and you can mix as many of both as you like (up to 50).

| | Microsoft, Gmail and IMAP | Web mailbox |
| --- | --- | --- |
| For | Microsoft 365, outlook.com, Gmail, iCloud, Fastmail, your own domain | Outlook for work or school, outlook.com, Gmail on the web, your own Exchange server |
| Sign in | Microsoft: in your own browser. Others: app password or password | On the page of the provider, as in a browser |
| Where you read | In Atrium | Outlook: in Atrium, or in its web page inside Atrium. Gmail on the web: in its page |
| In the one inbox, Today and search | All mail that is on this computer | The newest mail of its inbox. The archive of Outlook is in search too |
| Search over all mailboxes, offline | Yes | No |

## Microsoft 365 and Outlook.com

Choose **Microsoft 365 or Outlook.com** when you add the mailbox. Your own browser opens the page of Microsoft, where you often are signed in already and where your password manager and passkeys work. After that the mail is in Atrium itself, like Gmail: one inbox, search, offline, files and rules. It works the same on Windows, Mac and Linux, without Outlook.

- **Atrium never sees your password.** Microsoft gives it a key for your mail only, which is in the keychain of your system. Take it back at [myapps.microsoft.com](https://myapps.microsoft.com) or, for a personal account, [account.live.com/consent/Manage](https://account.live.com/consent/Manage).
- **What it asks for:** reading and changing your mail (IMAP), and sending mail.
- **Shared mailboxes** open with the account that has access. No second sign-in. An AI agent can ask for one too: `atriumd mail add microsoft info@example.com --session-of me@example.com`. To send from it your account needs the permission Send as or Send on behalf. When Atrium says that Microsoft does not let it send yet, open the settings of the shared mailbox and sign in again: Microsoft then asks for sending from shared mailboxes (`Mail.Send.Shared`).
- **Your organisation can say no.** Some want an administrator to approve every app, or have IMAP off. Atrium then says so; add the mailbox as a web page instead, see below.
- **Large files.** A mail of more than about 2 MB goes over SMTP, which many organisations have switched off. Atrium says so when that happens.
- **Every computer signs in by itself.** With sync your mailboxes come along, not their sign-in.

Atrium has a registration at Microsoft for this, made by Infaris, with client ID `7a473160-1f4b-44a6-b0ad-3fb33ea4f6db`. An administrator can approve it for a whole organisation. To use your own instead, set it with `PUT /v1/mail/microsoft` ([api-mail.md](api-mail.md)): an administrator makes it in Microsoft Entra, App registrations, with any organisation and personal accounts, the platform "Mobile and desktop applications" and `http://localhost` as redirect address. There is no secret. The permissions are the delegated `IMAP.AccessAsUser.All` and `SMTP.Send` of Office 365 Exchange Online, and `Mail.Send`, `Mail.Send.Shared` (only for sending from a shared mailbox), `offline_access`, `openid`, `profile` and `email` of Microsoft Graph.

## Outlook without an app registration

Many organisations do not let people connect mail programs: IMAP is off and an administrator has to approve every app. A web mailbox does not need any of that. It is Outlook on the web itself, in a page with its own cookies, and you sign in at Microsoft with everything your organisation asks for, such as a code on your phone.

- **Ten mailboxes, ten sign-ins.** Every mailbox has a session of its own, so accounts of different organisations do not get in each other's way.
- **Shared mailboxes.** A shared mailbox can use the sign-in of the mailbox that has access to it. Then you sign in once.
- **Ready before you ask.** A few seconds after a start Atrium opens the first mailboxes out of sight, as many as may stay awake, so they are there at once when you click. Pointing at a mailbox that sleeps already starts it. It does not do this when "Look for new mail in the others" is off, or while the window of Atrium is hidden.
- **Light.** Only the pages you used last stay in memory (one for every 8 GB of your computer, from two to eight, unless you change it; each takes a few hundred MB). When your computer runs short of memory, pages that you do not use go sooner, but never one in which you are writing (not on a Mac, which does not say how much is really free). The others sleep and Atrium looks one by one whether there is new mail.
- **Folders inside folders.** The arrow beside a folder shows what is in it, also when that are hundreds, and then there is a field to find one by its name.
- **Which account?** Microsoft can ask that again while you are still signed in. Atrium chooses the account of the mailbox itself; you only sign in when Microsoft really asks for it.
- **Faster still.** The lightning button above the page adds the same mailbox with the sign-in of Microsoft (or an app password of Gmail), so that the mail is in Atrium itself. When that works, Atrium asks whether the web page can go. When your organisation says no, nothing changes.
- **What Atrium reads.** The page of Outlook gets its lists from Microsoft, and Atrium looks along: it takes over who, what, when and whether there are files, for up to a few hundred mails at a time. It sends nothing to Microsoft itself and does not touch your sign-in. When Outlook does it another way, Atrium reads what the page shows, which is slower.
- **Mail opens in Atrium itself.** Click a mail of Outlook in **All inboxes**, **Today**, a search or among your chats, and you read the whole conversation in Atrium, like other mail. The page does the work out of sight: mostly in less than a second, and in a few seconds when the page sleeps or the mail is far down in a folder. Opening marks it as read in Outlook too. An answer or a forward opens in the page, with that mail, so it has the signature and rules of your organisation. **Open in Outlook** above the mail shows the page. The mailbox in the side bar still shows the page itself.
- **Pictures and files too.** Pictures that are pasted in a mail come a moment later, when the page has them. Click a file to open or save it, up to 30 MB. When the page does not show a picture or a file by itself, as with older mail that is folded away in a long conversation, or when two files have the same name, open the mail in its page. Not for Gmail on the web.
- **Move to a folder.** The move button above a mail lists the folders of Outlook, also those inside others. Atrium chooses the folder in the page of Outlook, only when the whole path is the same, and otherwise leaves the mail where it is. It takes a few seconds for each conversation and can mark it as read. Making a new folder happens in the page.
- **Flags, junk and undo.** The star of Atrium is the flag of Outlook: put it on or off in either, and **Starred** shows it. When Outlook is set to mark a flag as complete, taking the star away does that. **Move to junk** puts a mail in the junk folder, without reporting it to Microsoft. After archiving, throwing away or moving, **Undo** puts the mail back. Not for Gmail on the web.
- **The rules of your organisation still count.** If it only lets managed computers in, or asks you to sign in every day, that is also so in Atrium. Atrium does not go around that.

Agents and the command line work in web mailboxes too, by doing in the page what you would do there: list a folder, also the archive or one inside another folder, search in all folders or in one, read a whole conversation at once, archive, trash, move, flag or mark up to 25 mails in one go, download a file of a mail, and leave a new mail or an answer with your drafts. An answer is always a draft there; you send it. A search on this computer is instant, see below. In the page itself it also looks in the whole text: that takes a second or two when the page is awake and you are not using it, and up to about ten when it has to open first. All of this needs Atrium to be open, and can break for a while when Microsoft or Google change their page. If your organisation has rules for automatic tools or AI, they apply here as well.

## Search

- **Everything, at once.** While nothing else is going on, Atrium gets the text of all mail in your Microsoft, Gmail and IMAP mailboxes, folder by folder, the newest first. The archive and folders of your own are in it, junk and trash are not. In 100,000 mails a search then takes less than a tenth of a second, also offline. Settings, Accounts shows how far it is, and has the switch to turn it off. It takes about 800 MB of disk for every 100,000 mails.
- **Outlook on the web too.** While nothing else is going on, Atrium goes through the folders in the page, one by one, also those inside others and the archive. It keeps who, what, when, the first words, whether there are files and the folder, so a search finds an old customer at once, also by the name of the folder. The rest of the text stays in the page: **Also search on the server** looks there. The first time takes about half a second to a few seconds for each folder; after that only folders that changed are read again. Signing out of the mailbox removes it. It is not there for Gmail on the web.
- **Filters:** `from:noor`, `to:me`, `subject:offer`, `after:2026-01-31`, `before:2026-03-01`, `has:file`, and `"words that belong together"`. In Dutch too: `van:`, `aan:`, `onderwerp:`, `na:`, `voor:`, `heeft:bijlage`. And in German: `von:`, `an:`, `betreff:`, `nach:`, `vor:`, `hat:anhang`. They also work in web mailboxes; `has:file` finds there what Atrium has read since it looks at files, so also search on the server when something is missing.
- **Also search on the server** asks the mail servers, which look in files too, and the web mailboxes. When one of them did not answer, Atrium says which.

## Gmail

1. Turn on 2-step verification in your Google account.
2. Make an app password on [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
3. Paste its 16 letters in Atrium.

Some schools and companies turn app passwords off. Use **Gmail on the web** there.

## Your own domain

Fill in the address. Atrium looks up who handles the mail of the domain and fills in the servers for Microsoft, Google, Cirrux, Fastmail and iCloud, and for others that publish them. For any other provider you type the servers from its help pages.

**Cirrux** wants an app password: Settings, Mailboxes, your mailbox, **Passwords**, **New app password** ([its help page](https://cirrux.co/help/setup)). Make it under the mailbox that you add. When there is no Passwords tab, mail programs are turned off for your workspace.

## What you can do with it

All of this is for Microsoft, Gmail and IMAP mailboxes. A web mailbox has the functions of its provider. Its newest mail is in **All inboxes** and **Today** with the rest, also the part that Outlook calls Other. From there you can open, archive, trash, move it to a folder or give it a star (Outlook), and mark it as read or unread; Atrium does that in the page: at once when it is awake and has the button on the row, otherwise it takes a few seconds. Several mails go in one go. Also search on the server looks in the web mailboxes too.

- **Today.** The first page, for chats and mail together (it is also in the side bar, without a mailbox too): who waits for your answer, reminders and planned messages, unread mail from people, newsletters as one line, who did not answer you, what goes out today and what needs you.
- **Your name and the name of the mailbox.** Name in Edit mailbox is only for you, such as “Private”. Sender name is what people see who get your mail; leave it empty to show only your address. A web mailbox uses the name that its provider has.
- **Mail among your chats.** Off by default. Turn on Mail in the filter menu above your chats, or “Mail among your chats” in Settings, Accounts, and All chats and Unread show the mail of all inboxes between your chats, by date. A mail opens beside the list, and there E, R, A, F, U, S, H and # do the same as on the mail screen. The list has the mail that is on this computer; get older mail from the server on the mail screen. A mail of Gmail on the web opens in its own page.
- **A logo for each mailbox.** Right-click a mailbox, Edit mailbox, and choose a picture, such as the logo of the company. It takes the place of the letters, on this computer only. An AI agent can set it too.
- **Faces.** The photo of a sender comes from your chats: a contact with that address, somebody you linked (click the face of the sender, and Atrium asks whether it is the same person), or a colleague, at the mail domain of one of your mailboxes, with the name of a contact. Mail from one of your own mailboxes has its logo. The rest has letters: Atrium looks up no photos on the internet, because that would tell others who writes to you.
- **Folders inside folders.** The arrow beside a folder shows what is in it, and with many folders there is a field to find one. Right-click a folder to pin it at the top, or to make a new folder in it. Renaming and deleting folders is not in Atrium yet.
- **Moving mail.** Drag a mail, or all that you selected, to a folder; hold it above a closed folder and that opens. The folder button above a mail shows the same tree.
- **Send later.** The arrow next to Send has a few times, or type one: "friday 9am", "over 2 uur". The mail waits in the outbox, where you can change, send or cancel it. Atrium has to be open at that time; otherwise the mail goes out at the next start. When the connection breaks while a mail is being sent, nobody knows whether it arrived. Atrium then says so and never sends it again by itself.
- **Snooze** (H). The mail leaves the inbox and comes back on top at the time you choose. Only Atrium knows this: in other mail programs it stays where it is.
- **Remind me when nobody answers.** The bell while you write, or on a mail that you sent.
- **Newsletters.** Who sends them, how many, and how many you opened in Atrium. Before you unsubscribe you see what will be sent where. You can also archive or trash everything of one sender, or make a rule.
- **Rules.** They work on new mail in the inbox, from top to bottom. While you write one you see which mail it would hit now. The log shows what they did, with undo. A rule never deletes for good.
- **Signatures and templates.** One signature for each mailbox, above the old mail, with a logo or photo if you like. In the text of a mail the line `[image: name]` stands for the picture; take it out and the mail goes without. **Use the one from my sent mail** takes over the signature that Outlook or Gmail put under your mail before, with its formatting, links and pictures (it gets those from the internet once). While you write you see its text; when you change that text, it goes out as plain text. In a web mailbox the signature of Outlook or Gmail itself comes first, and that of Atrium is for mail of agents when the page has none. An agent can take over the signature of a mail that you sent, there too. Type / at the start of a line for a template; `{first name}` and other fields fill themselves in.
- **Files** of all mailboxes on one page.
- **When you read:** a sign-in code with a copy button, the trackers that were blocked, a warning when something is odd about the sender or a link, and the rest of the conversation. Click the face of the sender (I) for everything from that person, also their chats, so that you can answer there instead. When a network does not know the address, Atrium asks once whether somebody with the same name is the same person.
- **Files open in Atrium.** PDF, Word, Excel, csv and text open in the same window as files from a chat, without access to Atrium or the internet. Other files are downloaded.
- **Invitations.** A card above the mail says what, when (in your own time zone), where and from whom, and whether something changed or is cancelled. Yes, Maybe and No send the standard answer to the organiser, after Atrium says to whom it goes. The same answer goes out once. When the mail does not come from the organiser, the card says so. Your calendar does not know about your answer: use **Add to calendar** for that. An event that repeats is downloaded as a file, which you open with your calendar.
- **To a chat and back.** Send the text of a mail, what you selected in it, or a file to a chat, and a chat message as a mail. It opens with everything filled in, and you send it. In a mail with formatting, a selection does not count: shorten the text in the window that opens.
- **AI**, only after you added your own AI service in Settings, AI and speech, and only when you click, unless you turn on the preparing below: a summary, a translation, a first version of an answer, or your text shorter or friendlier. The text of that mail then goes to that service. What comes back is only text; Atrium never sends it by itself.
- **Answers ready.** Your AI service writes a first answer to mail that seems to want one, for one mail or for a few at once with **Prepare answers**. They wait on a page of their own, where you send, change or throw them away. What only you know is a gap such as `[which day]`, and Atrium does not send while a gap is left. For the tone it also gets up to three mails you sent that person before. Newsletters and automatic mail stay out, and so does mail with a sign-in code or a warning about the sender, unless you ask for it on that mail. With **Prepare answers to new mail** in Settings, AI and speech (off by default) this happens by itself for new mail, at most 40 a day.

G and then a letter goes to a page: T today, I inbox, S snoozed, O outbox, W waiting for an answer, F files, N newsletters, R rules.

## Good to know

- Deleting moves to the trash. Atrium never removes mail for good.
- Removing a mailbox from Atrium changes nothing on the server.
- Mail is shown without scripts, and pictures from the internet wait until you click.
- Passwords are in the keychain of your system. On Linux that is the Secret Service (GNOME Keyring, KWallet, KeePassXC). Without one, the password is in a file that only your user can read, and Atrium says so.
- A SOCKS proxy from the settings also works for Gmail and IMAP. An HTTP proxy only works for web mailboxes: with one, Gmail and IMAP connect directly.
- After your computer slept, mailboxes connect again by themselves.

What is stored where is in [privacy.md](privacy.md), what agents may do in [ai-agents.md](ai-agents.md).
