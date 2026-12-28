# Calendar

Your appointments next to your chats and mail. Open **Calendar** in the side bar, or press
<kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>A</kbd> (<kbd>⌘</kbd> <kbd>Shift</kbd> <kbd>A</kbd> on a Mac).

## Connect a calendar

Settings, Accounts, **Connect a calendar**.

| Calendar                           | How you sign in                                                                                                | What Atrium can do                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Calendar by Infaris**            | In your own browser, on infaris.com. For people who may use [Calendar](https://calendar.infaris.com).          | Every calendar you connected there comes along: Google, iCloud, Outlook, CalDAV and iCal. Read and change. |
| **Google**                         | Your address and an [app password](https://myaccount.google.com/apppasswords), which needs 2-step verification | Read and change                                                                                            |
| **iCloud**                         | Your address and an [app password](https://account.apple.com/account/manage)                                   | Read and change                                                                                            |
| **Microsoft 365**, **Outlook.com** | In your own browser. Some organisations have to approve Atrium first.                                          | Read and change                                                                                            |
| **CalDAV**                         | The address of the server, your name and password. For Nextcloud, Fastmail, your own server and others.        | Read and change                                                                                            |
| **iCal address**                   | An `https://` or `webcal://` address that ends in `.ics`                                                       | Only read                                                                                                  |

Use Calendar by Infaris when you have it: you sign in once and type nothing again. Do not connect the
same calendar directly as well, or Atrium gets its events twice.

**Mailboxes from Calendar**, next to that account in Settings, lists the mailboxes you have there. Atrium
fills in the address. You still sign in once or type the password, because Calendar does not give
passwords to other programs.

## Use it

- **Day, week, month and list.** The button with the name of what you see now, such as **Week**, has the others.
  Or press <kbd>D</kbd>, <kbd>W</kbd>, <kbd>M</kbd> or <kbd>L</kbd>. On a phone they are behind the button with
  the sliders, and it starts with the list. The small month and the list of calendars at the side choose what
  you see. Hiding a calendar only counts in Atrium.
- **Calendars.** The button with the calendar above the page shows or hides the side. In a narrow window it
  opens the list of calendars, and on a phone they are behind the button with the sliders. Click the name of an
  account to fold its calendars in; it then says how many of them you see. Atrium remembers both on this device.
- **Requests.** The button with the tray has the invitations in your mail of the last three months that still want
  an answer, and says how many. **Yes**, **Maybe** and **No** send the [answer](mail.md) to the organiser, after
  Atrium says to whom it goes. Click a request to see that day in your calendar. Did you answer somewhere else?
  Then hide it with the crossed-out eye.
- **Scroll the month.** The weeks go on above and below: scroll down for later and up for earlier, or press
  <kbd>↓</kbd> and <kbd>↑</kbd>. A week is as high as what is in it, so every event is there,
  with its time where there is room. On a phone a title takes up to three lines and the time is always there.
  A month begins under its own name. **Today** brings you back.
- **New event.** Click a free time, or press <kbd>N</kbd>. An event can last whole days, have a place, notes
  and a link to a meeting, and repeat every day, week, month or year.
- **Move.** Drag an event to another time or day, or drag its lower edge to make it longer or shorter.
  <kbd>Esc</kbd> lets go, and **Undo** puts it back. An event with guests opens first, so that nobody gets a
  message by accident.
- **The same event twice.** When an event is in more than one of the calendars you see, with the same title,
  start and end, Atrium asks whether to merge them. **Merge** counts for that title, also the next times it is
  there. **Always merge** counts for everything that is the same in those calendars. **Keep apart** leaves them.
  A merged event has a mark, and names all its calendars when you open it. **Unmerge** is there too. Every
  calendar keeps its own event: a change or deletion goes to each one that you can change.
- **Search.** Press <kbd>Ctrl</kbd> <kbd>K</kbd> (<kbd>⌘</kbd> <kbd>K</kbd> on a Mac) and type words from the title,
  place, notes or calendar. What comes next is on top, and an event that repeats is there once. Calendars that
  you hid count too. `in:calendar` finds only events, and `before:` and `after:` work here as well.
- **What comes next** is at the side, with a button to join the meeting.
- **Change or delete.** Click an event. The change goes to the calendar where the event belongs, so you see it
  on your phone too.
- **Today** shows the events of today and the coming week with your reminders and mail. An invitation in your
  mail that is in your calendar too is there once.

## Make it yours

The button with the sliders above the calendar, or Settings, Appearance, More options, **Calendar**:

- events in a light tint, a solid colour or with an outline
- the height of an hour, your working hours, and how long a new event takes
- the day the week starts on, weekends, week numbers, and whether what is over fades

The palette next to a calendar at the side gives it another colour. That is only in Atrium. These choices, and
which events you merged, go along with your [account](sync.md). Of a merged event that is a code made from its
title and calendar, not the title itself.

## Fast, also without internet

Atrium keeps your events from 3 months back to about a year ahead on your computer, and shows them from
there. It never waits for a server to open a page. In the background it asks Calendar by Infaris every
3 minutes what is new, iCal addresses every 15 minutes and the others every 5 minutes. It also looks when you
open the calendar or come back to Atrium.

## Limits

- Of an event that repeats you can change or delete one time, or delete the whole series. To change the whole
  series, use the calendar itself.
- One time of a series with guests in Calendar by Infaris can only be changed there, so that the guests hear
  about it.
- AI agents see the events as they are in the calendars, not merged.
- Requests come from mailboxes that you connected to Atrium (Microsoft, Gmail or IMAP). An invitation that is
  only in a calendar is not among them, and Atrium does not know what you answered in another program.
- An event stays in its calendar. To move it, make it again in the other one.
- Atrium shows how many people are invited, but does not invite people.
- Your calendars stay on the computer where you connected them. They do not sync to your other computers, and
  an [always-on Atrium](always-on.md) or the [cloud](cloud.md) does not have them. In the
  [browser](web.md#calendar) you see them through that computer.
- AI agents can ask you to connect a calendar, but see nothing of it, unless you choose otherwise in Settings, AI and speech ([docs](ai-agents.md#calendar)).

What is stored where is in [Privacy](privacy.md).
