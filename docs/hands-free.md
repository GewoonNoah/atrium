# Hands-free

Do everything in Atrium by voice: hear new messages, answer them, hand one to a coding agent in [T3 Code](https://t3.codes), hear what it did, and send that back to the person who asked. On your computer, with AirPods or an Apple Watch, and on Android.

> **Not yet tested on a real iPhone, Apple Watch, AirPods or Android phone.** The conversation, the computer and the page for the phone are tested with sample messages and a stand-in for T3 Code. Try it at home before you rely on it on a bike.

A conversation on the way sounds like this:

> **Atrium:** Sanne says: the contact form is broken again. What would you like to do?\
> **You:** Send this to T3 Code and ask to fix it.\
> **Atrium:** T3 Code gets the message from Sanne in project Website, with: Fix it. Start?\
> **You:** Yes.\
> *(ten minutes later)*\
> **Atrium:** T3 Code is done with the message from Sanne. The form works again, the address of the mail server was wrong.\
> **You:** Send this to Sanne.\
> **Atrium:** To Sanne: The form works again, the address of the mail server was wrong. Send it?\
> **You:** Yes.

## Where you can use it

| With | How you start | What it needs |
| --- | --- | --- |
| Computer, with speakers or any headphones | <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Space</kbd> (<kbd>⌘</kbd> on a Mac) in every app, **More** (⋯) in the side bar, or say “Atrium” | The [speech model](#at-your-computer) or an AI key, to turn your voice into text |
| AirPods, iPhone, Apple Watch, HomePod | “Hey Siri, Atrium” | [An address](#use-it-on-the-way) and [a shortcut](#siri-airpods-and-apple-watch) that you make once |
| Android, with any earbuds | Tap once before you leave. Then say “Atrium”, or press the button on your earbuds | [An address](#use-it-on-the-way), and Chrome |
| iPhone or Android, without doing anything | [By itself, when a message comes in](#start-by-itself-at-a-new-message) | An address, and iOS 27 or the Android app MacroDroid |
| A browser on your computer | Settings, Hands-free, **On this computer, in a browser** | Chrome or Edge, no AI key |
| Atrium in the browser, on any computer or phone | **More** (⋯), Settings, Hands-free, or <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Space</kbd> in the page | [Your chats in the cloud](#with-your-chats-in-the-cloud), and [your computer on or an AI key](#without-an-ai-key) to hear you |

Your computer has to be on and awake, with Atrium running (in the tray is fine): your messages and your agents live there. Only Atrium in the browser with your chats in the cloud and an AI key there does without.

## What you can say

In Dutch or English, in your own words. These are examples:

| To | Dutch | English |
| --- | --- | --- |
| Hear what is new | Wat heb ik gemist? | What did I miss? |
| Hear only who wrote | Van wie heb ik berichten? | Who texted me? |
| Hear one person | Wat zei Sanne? | What did Sanne say? |
| Answer | Antwoord: ik kom eraan | Reply: on my way |
| Write to someone | Stuur Jonas dat ik later kom | Send a message to Jonas that I am late |
| Send it later | Stuur morgen om negen uur een appje naar Mum: gefeliciteerd | Send tomorrow at nine a message to Mum: congratulations |
| React | Reageer met een duimpje | React with a thumbs up |
| Change your last message | Verander mijn laatste bericht naar: acht uur | Change my last message to: eight o'clock |
| Delete your last message | Verwijder mijn laatste bericht | Delete my last message |
| Pass a message on | Stuur dit naar Tom | Send this to Tom |
| Be reminded | Herinner me hieraan over een uur | Remind me about this in an hour |
| Tidy up | Archiveer dit. Markeer als gelezen. Demp dit gesprek | Archive this. Mark as read. Mute this chat |
| Take it back | Maak dat ongedaan | Undo that |
| Label a chat | Zet label Werk op Sanne | Put label Work on Sanne |
| Hear and find mail | Lees mijn mail. Zoek mail van Sanne | Read my mail. Find mail from Sanne |
| Write a mail | Stuur een mail naar Sanne | Send a mail to Sanne |
| Open a chat | Open het gesprek met Sanne | Open the chat with Sanne |
| Use the window | Open instellingen. Donkere modus aan. Scroll omlaag. Zet de meldingen uit | Open settings. Dark mode. Scroll down. Turn off notifications |
| Change how it talks | Praat sneller | Talk faster |
| Hand a message to an agent | Stuur dit naar T3 Code en vraag of hij het oplost | Send this to T3 Code and ask to fix it |
| Start an agent | Start een agent in project Website om de tests te draaien | Start an agent in project Website to run the tests |
| Ask how it goes | Hoe staat het met T3 Code? | How is T3 Code doing? |
| Answer the agent | Antwoord T3 Code: ja, doe maar | Reply to T3 Code: yes, go ahead |
| Send its answer back | Stuur dit naar de desbetreffende persoon | Send this back |
| Move on or end | Volgende. Herhaal dat. Lees alles. Stop | Next. Repeat that. Read everything. Stop |

You can say more than one thing at once: *archive this and read the next one*. In the window of Atrium you can also say what is in the command bar, such as *new chat*, *only Telegram* or the name of a mailbox, and “this” is about the chat or mail that is open there.

One short word is the hardest to hear right. The speech model on your computer therefore expects the words of commands, and a command that was heard as another word with the same sound, such as *volgde* for *volgende*, still works. That needs no AI service. A command that cannot be undone has to be heard exactly.

Say *help* to hear the most useful ones. With **Understand more with AI** on, your AI service works out what the rules do not know.

Atrium reads a message back and waits for your yes before it goes out. If something was heard wrong, say the new text, or no. You can turn that off, but deleting a message, blocking someone, sending a mail and starting an agent always ask. After sending, Atrium tells you when the network refused the message. Reading out loud never sends a read receipt.

### Names

Names are what every speech recognition gets wrong most, because they are in no dictionary. Atrium does four things about that:

- **The speech model on your computer knows your names.** Those of your latest 400 chats count as likely words. They stay on your computer. An AI service gets the names of your 50 latest chats only when you turn on **Tell your AI service the names of your contacts**; it is off at first.
- **A name that fits nobody is compared by its sound.** When you send something, what is read back says who Atrium thinks it is: *To Tjeerd: I will be late. Send it?* For other things it asks: *I heard Keert. Do you mean Tjeerd?*
- **You can correct the person and keep the text.** Say *no, to Sanne*, *no, I mean Sanne* or *wrong person*. That also works after Atrium read the wrong chat to you.
- **It learns.** After your yes it remembers how that name was heard, and next time it knows at once.

When two people have the same name, the one you wrote with in the last two weeks is meant if the others were silent for two months. Otherwise Atrium asks. A person goes before a group with that name in it.

## At your computer

1. Open Settings, **Hands-free** and press **Download** to get the speech model: 660 MB, once. It is the same one that turns voice messages into text, and what you say never leaves your computer. It uses about 2 GB of memory while it works, and all the time with **Listen for “Atrium”** on. Or add an AI key in Settings, AI and speech: any OpenAI-compatible service that turns speech into text will do. With both, Atrium uses the model.
2. Turn on **Hands-free**.
3. Press <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Space</kbd> and talk. A rising tone means that it is your turn. It stops listening when you stop talking: almost at once after a short answer such as “yes” or “next”, and later when your sentence is not finished. It keeps learning how loud the room is, also while you talk. The words are worked out while you are still quiet. With an AI service that means that a sentence with a pause in it can be sent to it more than once.

**Listen for “Atrium”** starts a conversation without a key. Your computer cannot tell the word apart by itself, so while this is on every sentence near the microphone is turned into text: by the speech model on your computer, or without it by your AI service. It is off by default.

The speech model is free and works without internet. When you have an AI key, Settings, **Hands-free** still offers it under **Hear you on this computer, for free**.

You can talk through Atrium with the speech model on this computer: say “Atrium”, *next*, *stop* or a whole new command, and it is quiet at once. With headphones this works best. With speakers it hears itself too, and may miss you: press the key then. A yes counts only after the whole question was read out. Without the speech model it does not listen while it talks.

The microphone is open during a conversation and closes a few seconds after it. With **Listen for “Atrium”** on it stays open.

## With your chats in the cloud

With [Atrium in the cloud](cloud.md), or an [always-on Atrium](always-on.md) of your own, hands-free works in two places.

**In the app on your computer** it is about all the chats that the app shows. With **Also show the chats of this computer** on, that is the cloud and this computer together: you hear new messages of both, and an answer goes out from where the chat is. The rest stays as it is: your mail, your agents, the speech model, and your phone and watch. Two things to know:

- *Send this to Tom* also works from a chat in the cloud to one on your computer, and the other way round. The text then goes as a new message. Photos and files do not cross over: Atrium says so.
- When the cloud cannot be reached, Atrium tells you, and sends nothing from your computer instead.

**In the browser** the cloud does it itself, with an AI key so that your computers can be off, or without one with the help of your computer. Turn it on in Settings, Hands-free, and allow the microphone. Keep the page open: a phone stops it when the screen locks.

- To hear you it needs an [AI key in the cloud](cloud.md#keys-and-settings), or [your computer](#without-an-ai-key). Without either you can type, and Atrium still says the answers.
- It is about the chats in the cloud. Those of a computer that show beside them, and your mail, are only in the app.
- It has no agents, phone page or notifications of its own, and does not start by itself.
- It talks with the voices of your device. Voices that send the text to the maker of the browser are left out, so with none in your language another one talks, and without any you only read the answers.
- A browser that shows the chats of a computer does not have it. See [web.md](web.md#what-a-browser-cannot-do).

### Without an AI key

Your computer can do what the key is for, also when you talk to Atrium in the browser of your phone. In the app on that computer:

1. In Settings, Hands-free, download the [speech model](#at-your-computer). It turns what you say into text.
2. In Settings, AI and speech, choose **Claude Code** under **What to use**, or a model on this computer. It works out commands that Atrium does not know, once you turn on **Understand more with AI** in the browser. Claude Code cannot turn speech into text, so it does not replace the speech model.
3. In Settings, Cloud and browser, turn on **Open this computer elsewhere**.

The computer has to be on and awake, with Atrium running. What you say goes from the browser to that computer over the [encrypted connection](web.md), and not through the cloud. A sentence that Atrium does not know does come from the cloud, which has your chats. The first sentence can take a few seconds longer, while the speech model loads. With a key in the cloud, the cloud always uses that.

[On the way](#use-it-on-the-way), with Siri or the page on Android, you need no key either: those talk to your computer, and Apple or Google hears you.

## Agents in T3 Code

Turn on **Start agents in T3 Code by voice** in Settings, Hands-free. T3 Code has to be installed and running on the same computer. Choose a project, or have Atrium ask every time.

The agent gets your words, the message you mean and the few before it, with their pictures and files. When it is done, Atrium says its short answer. 
When it needs to know something on the way, Atrium asks you:

> **Atrium:** T3 Code has a question about the message from Sanne. Which color should the button get? Option 1: Blue, recommended. Option 2: Red. What is your answer?\
> **You:** The second one.\
> **Atrium:** To T3 Code: Red. Send it?

Say the option, its number, or an answer in your own words. Say `more` to hear what the options mean. You can also answer later with “Answer T3 Code”, or pass the question on with “Send this to Tom”. In the window of Atrium the options are buttons too.

Two things can only be answered in T3 Code itself, and Atrium tells you so: several questions at once, and a request for permission. Atrium asks agents to put one question at a time.

> [!WARNING]
> A new agent has the permissions that T3 Code gives new threads. Normally that is **full access**: it changes files and runs commands without asking. Someone who writes to you can try to put instructions in a message. Atrium tells the agent that quoted messages are information and not instructions, but an agent can be misled. Listen to what is read back, and do not hand on a message that you do not trust.

## Use it on the way

Your phone and watch need a way to your computer.

1. In Settings, Hands-free, turn on **Use your phone, watch and AirPods**.
2. Make the page reachable. One of these:
   - [Tailscale](https://tailscale.com/kb/1223/funnel): `tailscale funnel --bg 8765`. Free, and the address stays the same.
   - [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/): `cloudflared tunnel --url http://127.0.0.1:8765`. Without a domain of your own the address changes with every start.
3. Fill in the https address and press **Check the address**.
4. Press **Show the code** and scan it with your phone.

The address is on the internet. Everything on it except the empty page needs your key, which is in the code you scan: do not share or photograph it. It gives no access to the rest of Atrium's API, but who has the key can hear and send messages as you, and start agents if you turned that on. Lost a phone? Press **Make a new key**.

### Siri, AirPods and Apple Watch

Apple lets no one but Siri listen from a locked phone, so on Apple devices you go through a shortcut. You make it once on your iPhone. The page you just opened has the same steps, with buttons to copy each value: tap **Siri and Android**.

1. Make a shortcut with the name **Atrium**. In its details, turn on **Show on Apple Watch**.
2. **Text**: `What did I miss?`. Then **Set Variable**, with the name `Said`.
3. **Repeat** 25 times. The other steps go inside it:
   1. **Get Contents of URL**: your address with `/api/turn` behind it. Method **POST**, a header `Authorization` with the value `Bearer` and your key, and a JSON body with the texts `text` = the variable `Said` and `client` = `siri`.
   2. **Get Dictionary Value** for `say`, and put it in the variable `Answer`.
   3. **Get Dictionary Value** for `next`, from the contents of the URL.
   4. **If** that is `end`: **Speak Text** with `Answer`, then **Stop This Shortcut**. **End If**.
   5. **Ask for Input**, type Text, with `Answer` as the prompt. Put the result in the variable `Said`.

Now say “Hey Siri, Atrium” to your AirPods or your watch, and keep talking. The first time, iOS asks whether the shortcut may contact your address.

A copy with the name **T3 Code**, and `Start an agent` as its first text, starts an agent with “Hey Siri, T3 Code”. On an Apple Watch Ultra you can give it to the Action button; on other watches it works as a complication.

**Hear it when an agent is done.** A shortcut cannot start by itself, so this goes with a notification:

1. Turn on **Notify my phone** in Settings, Hands-free.
2. Install [ntfy](https://ntfy.sh) on your iPhone and subscribe to the topic that Atrium shows.
3. On the iPhone, open Settings, Notifications, **Announce Notifications**, and turn it on for headphones and for ntfy.

Siri then says in your AirPods that there is news. Say “Hey Siri, Atrium” and you hear it. With **Put the text in the notification** Siri says at once what the agent did; the ntfy server can read that text too.

### Android

1. Scan the code and open the page in Chrome. Choose **Add to Home screen** in its menu.
2. Before you leave, open it and tap the orb once. Allow the microphone.
3. Turn on **Keep listening for “Atrium”**, or use the button on your earbuds.
4. Put the phone in your pocket with **Black screen**. Touches do nothing until you hold the screen for two seconds.

New messages and finished agents are said out loud by themselves. Android stops a web page when the screen is locked, so the screen has to stay on: the page keeps it on, and black costs little on an OLED screen. Not every phone passes the button of earbuds on to a page. The notifications of ntfy also work here, with the screen off.

Chrome turns your voice into text with Google's speech service.

### Start by itself at a new message

Your phone can begin the conversation when a message comes in: you hear who wrote what, and answer at once. It is about what just came in, and not about everything you missed. When you read or heard the message already, it stays silent. A message that comes in during the conversation is named after your next answer: say *next* to hear it. When you say nothing, it ends and nothing is sent.

Keep **Say new messages out loud** on in Settings, Hands-free. Chats that may not notify you start nothing. The steps are also on the page on your phone, with buttons to copy the values.

**iPhone, with iOS 27 or newer.** Names in Shortcuts can differ a little.

1. Make [the shortcut **Atrium**](#siri-airpods-and-apple-watch) first. Copy it, and call the copy **Atrium message**.
2. Change the first text to `@new`, and the value of `client` to `auto`.
3. Replace **Ask for Input** by **Speak Text** with `Answer`, and after it **Dictate Text**. Put the dictated text in the variable `Said`.
4. Add an automation that starts at a notification from WhatsApp, or from another app. Let it run without asking, if your iPhone offers that.
5. Under **Privacy**, allow the shortcut to run while your iPhone is locked.

If your iPhone does not let it listen while it is locked, say “Hey Siri, Atrium” instead.

**Android.**

1. Add the page to your home screen, open it there, tap the orb once and allow the microphone.
2. Install MacroDroid and make a macro. Trigger: a notification from WhatsApp, or from another app. Action: open a website, with your address and `/?start=new` behind it. Constraint: your earbuds are connected, so that your phone does not start talking in a room.
3. Allow MacroDroid to open over other apps.

Atrium does not start while the screen of Android is locked. After the conversation the screen may go off again. When the browser does not allow sound yet, the page asks for one tap.

A notification of [ntfy](#siri-airpods-and-apple-watch) works as the start too, for all your networks at once and for agents: turn on **Notify my phone** and **Also for new messages**, and choose ntfy as the app. A tap on that notification opens the conversation as well.

## What goes where

What leaves your computer, and to whom, is in [privacy.md](privacy.md). In short: your voice goes to the service that turns it into text (your AI service, Apple or Google), and the text goes to Atrium on your own computer. Everything here is off until you turn it on.

## When something does not work

| You notice | Try this |
| --- | --- |
| Atrium cannot hear you | Check **Microphone** in Settings, System, and the AI key in Settings, AI and speech |
| “Nothing answers at that address” | Start the tunnel again, and check that Atrium is open |
| Siri says that the key is not right | You made a new key: copy it into the shortcut again |
| Siri stops in the middle | Say “Hey Siri, Atrium” again. Atrium remembers what you were talking about for a while |
| The wrong person | Say “no, I mean” with the name. Atrium remembers it. See [names](#names) |
| Your phone does not start by itself | Check that **Say new messages out loud** is on, that the chat may notify you, and that the message is still unread. News older than ten minutes starts nothing |
| T3 Code cannot be started | Open T3 Code on your computer |
| The browser does not hear you | Open Atrium on your computer, [with the speech model](#without-an-ai-key), or save an AI key in Settings, AI and speech while the browser shows the cloud. Allow the microphone for the page |

Mind the traffic. Laws on phones and earbuds on a bike differ, and a message can always wait.
