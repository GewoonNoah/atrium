import { ALL_INBOXES } from '@/lib/mail'
import { viaName } from '@/lib/accounts'
import { t3Installed } from '@/lib/t3'
import { appearanceCommands } from './customize/commands'
import { useHands } from '@/lib/handsfree'
import { keysOf, showCombo, type HotkeyId } from '@/lib/hotkeys'
import { lockNow, useLock } from '@/lib/appLock'
import { showMailKey, type MailKey } from '@/lib/mailKeys'
import { emptyRule, ruleFrom } from '@/lib/mailRules'
import type { MailPageId } from '@/store/mail'
import { isWebVersion } from '@/lib/web'
import { chatList, conversationKey } from '@/lib/chatList'
import type { Conversation } from '@/lib/merge'
import { mailOfRow } from '@/lib/mixed'
import { markKeyboardNav } from '@/lib/navIntent'
import { networkInfo } from '@/lib/networks'
import { favouritesIn, privateByDefault } from '@/lib/prefs'
import { isTouch } from '@/lib/screen'
import { resolveTheme } from '@/lib/theme'
import { snoozePresets } from '@/lib/time'
import type { Message } from '@/api/types'
import { useStore, type AppState } from '@/store'
import { conversationByKey, mergeTimeline } from '@/store/selectors'
import type { SettingsSection } from '@/store/types'
import { mailActions, targetMails } from './mail/keys'
import { askLeave } from './mail/leave'
import {
  acceptRequest,
  askAbout,
  can,
  canSplit,
  confirmBlock,
  canDelete,
  confirmDelete,
  confirmLeave,
  exportConversation,
  hasOwnWindow,
  hasPageWindow,
  isMentionsOnly,
  muteFor,
  onlyMentions,
  openBeside,
  openInWindow,
  openOther,
  openOwnWindow,
  toggleRead,
  unmute,
} from './chatActions'
import { allows, askRow, copyText, filesOf, isSettled, pointedRow } from './messageActions'
import { mailHere } from '@/lib/home'
import { newEventToday } from './calendar/newEvent'
import { openNextEvent } from './calendar/nextEvent'
import { copyPicture, isPicture } from './thread-parts/save'
import { isExtra, isPane } from '@/lib/page'
import { placeNow, splitHost } from '@/lib/split'

export interface Command {
  id: string
  label: string
  shortcut?: string
  /** Extra words that should also find this command. */
  keywords?: string
  run: () => void
}

const targetKey = (s: AppState): string | null => {
  const key = s.cursorKey ?? s.activeKey
  return mailOfRow(key) ? null : key
}

export function focusComposer(): void {
  document.querySelector<HTMLElement>('[data-composer]')?.focus()
}

/**
 * Whoever picks a chat, in the list or in the search bar, wants to write in it. This waits until the
 * chat is there and the search bar has given the focus back. With a finger the on-screen keyboard
 * would cover the chat.
 */
export function writeNext(): void {
  if (!isTouch()) setTimeout(focusComposer, 0)
}

/** The composer listens for these; the shortcut layer does not know how it attaches files. */
const composerEvent =
  (name: 'atrium:attach' | 'atrium:voice' | 'atrium:emoji' | 'atrium:schedule') => (): void => {
    window.dispatchEvent(new CustomEvent(name))
  }

/** The messages on the screen of the open chat. */
const openMessages = (s: AppState): Message[] => {
  if (s.past && s.past.key === s.activeKey) return s.past.messages
  const c = s.activeKey ? conversationByKey(s, s.activeKey, Date.now()) : null
  return mergeTimeline((c?.chatIds ?? []).map((id) => s.messages[id]))
}

/** Answers the message above or below the one that is answered now; past the newest is none. */
function stepReply(s: AppState, by: 1 | -1): void {
  const list = openMessages(s).filter((m) => allows(m, 'reply', s.chats[m.chat_id]?.capabilities))
  const at = s.replyTo ? list.findIndex((m) => m.id === s.replyTo?.id) : list.length
  if (at < 0) return
  const next = list[at + by]
  if (!next) {
    if (by === 1) s.setReplyTo(null)
    return
  }
  s.setReplyTo(next)
  const row = document.querySelector(`.timeline [data-message="${CSS.escape(next.id)}"]`)
  if (row) row.scrollIntoView({ block: 'nearest' })
  else useStore.setState({ highlightId: next.id })
}

const showTab =
  (tab: Parameters<AppState['setTab']>[0]) =>
  (s: AppState): void => {
    s.setNetworkFilter(null)
    s.setLabelFilter(null)
    s.setInboxHidden(false)
    s.setTab(tab)
  }

/** Whoever was writing goes on writing in the chat that this opens. */
export function goOnWriting(open: () => void): void {
  const writing = document.activeElement?.matches('[data-composer]')
  open()
  if (writing) setTimeout(focusComposer, 0)
}

function openStep(s: AppState, by: 1 | -1): void {
  // From the chat that is open, not from where the cursor was left.
  if (s.activeKey) s.setCursor(s.activeKey)
  goOnWriting(() => {
    s.moveCursor(by)
    s.openCursor()
  })
}

function confirmReadAll(s: AppState): void {
  s.openDialog({
    type: 'confirm',
    title: 'Mark everything as read?',
    text: 'Every chat in your inbox is marked as read. Senders may see that you read their messages.',
    action: 'Mark as read',
    run: () => {
      // Only conversations that were unread when the question opened, even outside this tab.
      const keys = new Set<string>()
      for (const chat of chatList(s.chats).all)
        if (chat.unread_count > 0) keys.add(conversationKey(chat))
      s.readAll(keys)
    },
  })
}

/** What every shortcut does. The command bar runs the same functions. */
const TEXT_STEPS = ['small', 'normal', 'large', 'huge'] as const

function stepTextSize(s: AppState, by: number): void {
  const at = TEXT_STEPS.indexOf(s.prefs.textSize)
  s.setPref('textSize', TEXT_STEPS[Math.min(3, Math.max(0, at + by))] ?? 'normal')
}

export const hotkeyActions: Record<HotkeyId, (s: AppState) => void> = {
  palette: (s) => s.setPaletteOpen(!s.paletteOpen),
  find: (s) => {
    if (!s.activeKey) return
    if (s.side?.type === 'find') {
      document.querySelector<HTMLInputElement>('[data-find-input]')?.select()
    } else s.setSide({ type: 'find' })
  },
  goDate: (s) => {
    if (s.activeKey && !mailOfRow(s.activeKey)) s.openDialog({ type: 'go-date' })
  },
  next: (s) => s.moveCursor(1),
  previous: (s) => s.moveCursor(-1),
  nextUnread: (s) => goOnWriting(() => s.openNextUnread()),
  nextOpen: (s) => openStep(s, 1),
  previousOpen: (s) => openStep(s, -1),
  showAll: showTab('all'),
  showUnread: showTab('unread'),
  showLater: showTab('later'),
  showPeople: showTab('people'),
  messages: () => [...document.querySelectorAll<HTMLElement>('.timeline .msg')].at(-1)?.focus(),
  latest: () => {
    window.dispatchEvent(new CustomEvent('atrium:latest'))
  },
  files: (s) => {
    if (s.activeKey) s.setSide(s.side?.type === 'files' ? null : { type: 'files' })
  },
  back: (s) => goOnWriting(() => s.goBack()),
  forward: (s) => goOnWriting(() => s.goForward()),
  calendar: (s) => s.setView(s.view === 'calendar' ? 'inbox' : 'calendar'),
  mail: (s) => (s.view === 'mail' ? s.setView('inbox') : s.openMail(ALL_INBOXES)),
  chats: showTab('all'),
  today: (s) => s.setView('today'),
  nextEvent: () => void openNextEvent(),
  calls: (s) => s.setView('calls'),
  allFiles: (s) => s.setView('files'),
  ask: () => useStore.setState({ view: 'ask', askIn: null }),
  communities: (s) => s.setView('communities'),
  stats: (s) => s.setView('stats'),
  showGroups: showTab('groups'),
  showArchived: showTab('archived'),
  showDrafts: showTab('drafts'),
  showUnanswered: showTab('unanswered'),
  newChat: (s) => s.openDialog({ type: 'new-chat' }),
  newMail: (s) => void s.startMail({}),
  newEvent: newEventToday,
  reply: focusComposer,
  replyUp: (s) => stepReply(s, -1),
  replyDown: (s) => stepReply(s, 1),
  reactLast: (s) => {
    // In old messages the last one is not on the screen, and a reaction reaches people.
    if (s.past && s.past.key === s.activeKey) return
    const last = openMessages(s).findLast((m) => !m.sender.is_me && !m.deleted && isSettled(m))
    const caps = last && s.chats[last.chat_id]?.capabilities
    const emoji = favouritesIn(s.prefs.quickReactions, caps?.reactions)[0]
    if (last && emoji && caps?.react) void s.toggleReaction(last, emoji)
  },
  copyLast: (s) => {
    const pictures = (m: Message) => (isSettled(m) ? filesOf(m).filter(isPicture) : [])
    const last = openMessages(s).findLast(
      (m) => allows(m, 'copy', undefined) || pictures(m).length === 1,
    )
    if (!last) return
    const [picture] = pictures(last)
    // A photo without words is what there is to copy.
    if (allows(last, 'copy', undefined)) copyText(last.text)
    else if (picture) void copyPicture(picture)
  },
  emoji: composerEvent('atrium:emoji'),
  sendLater: composerEvent('atrium:schedule'),
  broadcast: (s) => s.openDialog({ type: 'broadcast' }),
  attach: composerEvent('atrium:attach'),
  voice: composerEvent('atrium:voice'),
  select: (s) => {
    const key = targetKey(s)
    if (key) s.select(key)
  },
  archive: (s) => {
    if (s.selected.length > 0) return s.changeSelected('archive')
    const key = targetKey(s)
    const c = key ? conversationByKey(s, key, Date.now()) : null
    if (!c) return
    markKeyboardNav()
    if (c.archived) s.unarchive(c.key)
    else s.archive(c.key)
  },
  later: (s) => {
    const key = targetKey(s)
    if (!key) return
    markKeyboardNav(30_000)
    s.openDialog({ type: 'snooze', key })
  },
  unread: (s) => {
    if (s.selected.length > 0) return s.changeSelected('read')
    markKeyboardNav()
    s.markUnread()
  },
  pin: (s) => s.togglePin(),
  mute: (s) => (s.selected.length > 0 ? s.changeSelected('mute') : s.toggleMute()),
  low: (s) => {
    markKeyboardNav()
    s.toggleLowPriority()
  },
  labels: (s) => {
    const key = targetKey(s)
    if (key) s.openDialog({ type: 'labels', key })
  },
  merge: (s) => {
    const key = targetKey(s)
    if (key?.startsWith('c:')) s.openDialog({ type: 'merge', key })
  },
  handsfree: () => {
    if (isWebVersion) return
    // One page talks: the main one, also when a pane of it has the keys.
    if (isPane) splitHost()?.handsfree()
    else if (!isExtra) useHands.getState().talk()
  },
  editChat: (s) => {
    const key = targetKey(s)
    if (key) s.openDialog({ type: 'edit-chat', key })
  },
  rename: (s) => {
    const key = targetKey(s)
    if (key) s.openDialog({ type: 'rename', key })
  },
  archiveRead: (s) => s.archiveRead(),
  readAll: confirmReadAll,
  undo: (s) => s.undoLast(),
  msgReply: (s) => {
    // Already answering this one: nothing changes, so only the cursor has to go back.
    if (s.replyTo && pointedRow()?.dataset.message === s.replyTo.id) focusComposer()
    else askRow({ action: 'reply' })
  },
  msgReact: () => askRow({ action: 'react' }),
  msgCopy: () => askRow({ action: 'copy' }),
  msgCopyImage: () => askRow({ action: 'copyImage' }),
  msgSave: () => askRow({ action: 'save' }),
  msgOpen: () => askRow({ action: 'open' }),
  msgForward: () => askRow({ action: 'forward' }),
  msgBookmark: () => askRow({ action: 'bookmark' }),
  msgRemind: () => askRow({ action: 'remind' }),
  msgThread: () => askRow({ action: 'thread' }),
  msgEdit: () => askRow({ action: 'edit' }),
  msgTranslate: () => askRow({ action: 'translate' }),
  msgInfo: () => askRow({ action: 'info' }),
  msgSelect: () => askRow({ action: 'select' }),
  msgDelete: () => askRow({ action: 'delete' }),
  focus: (s) => {
    if (s.activeKey) s.setInboxHidden(!s.inboxHidden)
  },
  window: (s) => {
    const key = targetKey(s)
    const c = key ? conversationByKey(s, key, Date.now()) : null
    if (c && hasOwnWindow()) openOwnWindow(c)
  },
  split: () => (canSplit() ? openOther() : undefined),
  newWindow: (s) => (hasPageWindow() ? openInWindow(placeNow(s)) : undefined),
  nextPane: () => splitHost()?.next(),
  incognito: (s) => s.toggleIncognito(),
  panel: (s) => s.setPanelOpen(!(s.panelOpen && !s.side)),
  theme: (s) => s.toggleTheme(),
  settings: (s) => s.openSettings(),
  lock: (s) => {
    if (!lockNow()) s.openSettings('privacy', 'app-lock')
  },
  bookmarks: (s) => s.openDialog({ type: 'bookmarks' }),
  reminders: (s) => s.openDialog({ type: 'reminders' }),
  zoomIn: (s) => stepTextSize(s, 1),
  zoomOut: (s) => stepTextSize(s, -1),
  zoomReset: (s) => s.setPref('textSize', 'normal'),
}

const shortcutOf = (s: AppState, id: HotkeyId): string => showCombo(keysOf(id, s.prefs.hotkeys))

/** Commands about one conversation. */
export function conversationCommands(
  s: AppState,
  c: Conversation,
  now: number,
  ai = false,
): Command[] {
  const presets = snoozePresets(now)
  const [today, tomorrow, week] = (['later-today', 'tomorrow', 'next-week'] as const).map((id) =>
    presets.find((p) => p.id === id),
  )
  const commands: Command[] = []
  const key = c.key
  if (c.request) {
    commands.push({ id: 'accept', label: 'Accept request', run: () => acceptRequest(c) })
  }
  if (c.snoozedUntil !== null) {
    commands.push({
      id: 'unsnooze',
      label: 'Bring back to the inbox now',
      keywords: 'later snooze remind',
      run: () => s.unsnooze(key),
    })
  }
  for (const [preset, label, shortcut] of [
    [tomorrow, 'Remind me tomorrow at 9:00', shortcutOf(s, 'later')],
    [today, `Remind me today at ${today?.hint}`, undefined],
    [week, 'Remind me on Monday at 9:00', undefined],
  ] as const) {
    if (!preset) continue
    commands.push({
      id: `snooze-${preset.id}`,
      label,
      shortcut,
      keywords: 'later snooze',
      run: () => s.snooze(preset.at, key),
    })
  }
  commands.push(
    {
      id: 'snooze-pick',
      label: 'Remind me later…',
      keywords: 'snooze pick date time',
      run: () => s.openDialog({ type: 'snooze', key }),
    },
    c.archived
      ? {
          id: 'unarchive',
          label: 'Move to inbox',
          keywords: 'archive restore',
          run: () => s.unarchive(key),
        }
      : {
          id: 'archive',
          label: 'Archive',
          shortcut: shortcutOf(s, 'archive'),
          run: () => s.archive(key),
        },
    {
      id: 'read',
      label: c.unread > 0 ? 'Mark as read' : 'Mark as unread',
      shortcut: shortcutOf(s, 'unread'),
      run: () => toggleRead(c),
    },
    {
      id: 'pin',
      label: c.pinned ? 'Unpin' : 'Pin to the top',
      shortcut: shortcutOf(s, 'pin'),
      run: () => s.togglePin(key),
    },
    {
      id: 'mute',
      label: c.muted || isMentionsOnly(c) ? 'Unmute' : 'Mute',
      shortcut: shortcutOf(s, 'mute'),
      keywords: 'notifications silence',
      run: () => (c.muted || isMentionsOnly(c) ? unmute(c) : s.toggleMute(key)),
    },
    {
      id: 'mute-1h',
      label: 'Mute for 1 hour',
      keywords: 'notifications silence',
      run: () => muteFor(c, 1),
    },
    {
      id: 'mute-8h',
      label: 'Mute for 8 hours',
      keywords: 'notifications silence',
      run: () => muteFor(c, 8),
    },
  )
  if (c.kind !== 'dm') {
    commands.push({
      id: 'mentions',
      label: isMentionsOnly(c) ? 'Notify me for every message' : 'Only notify me when mentioned',
      keywords: 'mute mention group',
      run: () => onlyMentions(c, !isMentionsOnly(c)),
    })
  }
  commands.push(
    {
      id: 'incognito',
      label: 'Read privately on or off',
      shortcut: shortcutOf(s, 'incognito'),
      keywords: 'incognito receipts typing hidden',
      run: () => s.toggleIncognito(key),
    },
    {
      id: 'low',
      label: c.lowPriority ? 'Back to the inbox from low priority' : 'Move to low priority',
      shortcut: shortcutOf(s, 'low'),
      run: () => s.toggleLowPriority(key),
    },
    {
      id: 'labels',
      label: 'Labels…',
      shortcut: shortcutOf(s, 'labels'),
      keywords: 'tag',
      run: () => s.openDialog({ type: 'labels', key }),
    },
    {
      id: 'edit-chat',
      label: 'Edit chat…',
      shortcut: shortcutOf(s, 'editChat'),
      keywords: 'change name photo labels notifications sound pin mute settings',
      run: () => s.openDialog({ type: 'edit-chat', key }),
    },
    {
      id: 'rename',
      label: 'Rename…',
      shortcut: shortcutOf(s, 'rename'),
      run: () => s.openDialog({ type: 'rename', key }),
    },
    {
      id: 'find',
      label: 'Search in this chat',
      shortcut: shortcutOf(s, 'find'),
      keywords: 'find messages',
      run: () => s.setSide({ type: 'find' }),
    },
    {
      id: 'go-date',
      label: 'Go to a date…',
      shortcut: shortcutOf(s, 'goDate'),
      keywords: 'jump day calendar back history when first message start',
      run: () => {
        if (s.activeKey !== key) s.openConversation(key)
        s.openDialog({ type: 'go-date' })
      },
    },
    {
      id: 'files',
      label: 'Photos, links and files',
      shortcut: shortcutOf(s, 'files'),
      keywords: 'media shared gallery',
      run: () => s.setSide({ type: 'files' }),
    },
    {
      id: 'details',
      label: s.panelOpen && !s.side ? 'Hide details' : 'Show details',
      shortcut: shortcutOf(s, 'panel'),
      keywords: 'panel sidebar contact info',
      run: () => hotkeyActions.panel(s),
    },
    {
      id: 'export-txt',
      label: 'Export chat as text',
      keywords: 'save download',
      run: () => void exportConversation(c, 'txt'),
    },
    {
      id: 'export-json',
      label: 'Export chat as JSON',
      keywords: 'save download',
      run: () => void exportConversation(c, 'json'),
    },
  )
  if (ai) {
    commands.push({
      id: 'summary',
      label: 'Summarise this chat',
      keywords: 'ai',
      run: () => s.openDialog({ type: 'summary', key }),
    })
    commands.push({
      id: 'ask-chat',
      label: 'Ask about this chat…',
      keywords: 'ai question find answer',
      run: () => askAbout(c),
    })
  }
  if (t3Installed()) {
    commands.push({
      id: 't3',
      label: 'Send to T3 Code…',
      keywords: 'agent claude codex',
      run: () => s.openDialog({ type: 't3', key }),
    })
  }
  if (canSplit()) {
    commands.push({
      id: 'beside',
      label: 'Open beside',
      keywords: 'split screen two columns',
      run: () => openBeside({ view: 'inbox', key }),
    })
  }
  if (hasOwnWindow()) {
    commands.push({
      id: 'window',
      label: 'Open in own window',
      shortcut: shortcutOf(s, 'window'),
      keywords: 'detach',
      run: () => openOwnWindow(c),
    })
  }
  if (c.kind === 'dm' && c.contactId) {
    commands.push({
      id: 'merge',
      label: 'Merge with another contact…',
      shortcut: shortcutOf(s, 'merge'),
      keywords: 'combine person',
      run: () => s.openDialog({ type: 'merge', key }),
    })
  }
  if (c.kind !== 'dm' && can(c, 'leave')) {
    commands.push({ id: 'leave', label: 'Leave group…', run: () => confirmLeave(c) })
  }
  if (c.kind === 'dm' && can(c, 'block')) {
    commands.push({ id: 'block', label: 'Block…', run: () => confirmBlock(c, false) })
  }
  if (c.kind === 'dm' && can(c, 'report')) {
    commands.push({ id: 'report', label: 'Report and block…', run: () => confirmBlock(c, true) })
  }
  if (canDelete(c)) {
    commands.push({ id: 'delete', label: 'Delete chat…', run: () => confirmDelete(c) })
  }
  const own = new Set(commands.map((c) => c.id))
  return [...commands, ...appearanceCommands.filter((c) => !own.has(c.id))]
}

export const MAIL_COMMANDS: [MailKey, string, string?][] = [
  ['reply', 'Reply'],
  ['replyAll', 'Reply to all'],
  ['forward', 'Forward'],
  ['archive', 'Archive'],
  ['trash', 'Move to the trash', 'delete remove'],
  ['junk', 'Move to junk', 'spam'],
  ['unread', 'Mark as read or unread'],
  ['star', 'Add or remove the star', 'flag'],
  ['snooze', 'Snooze, or back to the inbox', 'snooze later remind'],
  ['about', 'Show or hide who sent this', 'person sender contact files'],
]

/** Commands about the open mail, or the selected ones. */
export function mailCommands(s: AppState): Command[] {
  const ids = targetMails(s)
  const one = ids.length === 1 ? s.mail.messages[ids[0] ?? ''] : undefined
  if ((s.view !== 'mail' && s.view !== 'inbox') || ids.length === 0) return []
  const commands = MAIL_COMMANDS.map<Command>(([key, label, keywords]) => ({
    id: `mail-${key}`,
    label,
    keywords: `mail email ${keywords ?? ''}`,
    shortcut: showMailKey(key, s.prefs.hotkeys),
    run: () => mailActions[key](s),
  }))
  if (one)
    commands.push({
      id: 'mail-make-rule',
      label: 'Make a rule of this…',
      keywords: 'mail email filter automatic',
      run: () => s.openDialog({ type: 'mail-rule', rule: ruleFrom(one) }),
    })
  if (one?.list)
    commands.push({
      id: 'mail-unsubscribe',
      label: 'Unsubscribe…',
      keywords: 'mail email newsletter leave stop',
      run: () => void askLeave(one.id),
    })
  return commands
}

export const MAIL_PAGES: [MailPageId, string, string, MailKey?][] = [
  ['today', 'Mail: Today', 'start overview', 'today'],
  ['ready', 'Mail: Answers ready', 'ai drafts concepts reply'],
  ['snoozed', 'Mail: Snoozed', 'snoozed later', 'snoozed'],
  ['outbox', 'Mail: Outbox', 'planned scheduled send later', 'outbox'],
  ['waiting', 'Mail: Waiting for an answer', 'follow up reminder', 'waiting'],
  ['files', 'Mail: Files', 'attachments documents pictures', 'files'],
  ['newsletters', 'Mail: Newsletters', 'unsubscribe lists', 'newsletters'],
  ['rules', 'Mail: Rules', 'filters automatic', 'rules'],
  ['texts', 'Mail: Signatures and templates', 'snippets'],
]

const SETTINGS: [SettingsSection, string][] = [
  ['accounts', 'Accounts'],
  ['appearance', 'Appearance'],
  ['privacy', 'Privacy'],
  ['notifications', 'Notifications'],
  ['writing', 'Writing'],
  ['rules', 'Labels and rules'],
  ['shortcuts', 'Actions and shortcuts'],
  ['extras', 'AI and speech'],
  ['system', 'System'],
  ['about', 'About'],
]

const SHOW: [string, string, Parameters<AppState['setTab']>[0], HotkeyId?][] = [
  ['unread', 'Show unread chats', 'unread', 'showUnread'],
  ['later', 'Show chats for later', 'later', 'showLater'],
  ['people', 'Show people', 'people', 'showPeople'],
  ['groups', 'Show groups', 'groups', 'showGroups'],
  ['channels', 'Show channels', 'channels'],
  ['drafts', 'Show drafts', 'drafts', 'showDrafts'],
  ['unanswered', 'Show unanswered chats', 'unanswered', 'showUnanswered'],
  ['low', 'Show low priority chats', 'low'],
  ['requests', 'Show message requests', 'requests'],
  ['archived', 'Show archived chats', 'archived', 'showArchived'],
]

export function appCommands(s: AppState, now = Date.now()): Command[] {
  const dark = resolveTheme(s.prefs.theme) === 'dark'
  const hidden = privateByDefault(s.prefs)
  const hk = (id: HotkeyId): string => shortcutOf(s, id)
  const commands: Command[] = [
    {
      id: 'new-chat',
      label: 'New chat…',
      shortcut: hk('newChat'),
      keywords: 'start message compose group',
      run: () => s.openDialog({ type: 'new-chat' }),
    },
    ...(Object.values(s.accounts).some((a) => a.network === 't3code')
      ? [
          {
            id: 'new-coder',
            label: 'New agent…',
            keywords: 't3 code claude codex start',
            run: () => s.openDialog({ type: 'new-coder' }),
          },
        ]
      : []),
    {
      id: 'broadcast',
      label: 'Send to several chats…',
      shortcut: hk('broadcast'),
      keywords: 'broadcast many',
      run: () => s.openDialog({ type: 'broadcast' }),
    },
    {
      id: 'mail',
      label: s.view === 'mail' ? 'Back to the chats' : 'Mail',
      shortcut: hk('mail'),
      keywords: 'email inbox outlook gmail',
      run: () => hotkeyActions.mail(s),
    },
    {
      id: 'mail-new',
      label: 'New mail…',
      shortcut: s.view === 'mail' ? showMailKey('compose', s.prefs.hotkeys) : hk('newMail'),
      keywords: 'email write compose send',
      run: () => void s.startMail({}),
    },
    {
      id: 'mail-search',
      label: 'Search mail…',
      shortcut: s.view === 'mail' ? showMailKey('search', s.prefs.hotkeys) : undefined,
      keywords: 'email find',
      run: () => {
        s.openMail({ mailbox: null, folder: null })
        // The field is there once the screen is.
        requestAnimationFrame(() => requestAnimationFrame(() => mailActions.search(s)))
      },
    },
    ...(s.mail.boxes.length > 0 ? MAIL_PAGES : []).map<Command>(([page, label, keywords, key]) => ({
      id: `mail-page-${page}`,
      label,
      shortcut: key && s.view === 'mail' ? showMailKey(key, s.prefs.hotkeys) : undefined,
      keywords: `email ${keywords}`,
      run: () => s.openMailPage(page),
    })),
    {
      id: 'mail-new-rule',
      label: 'New mail rule…',
      keywords: 'email filter automatic',
      run: () => s.openDialog({ type: 'mail-rule', rule: emptyRule() }),
    },
    {
      id: 'mail-new-template',
      label: 'New mail template…',
      keywords: 'email snippet',
      run: () => s.openDialog({ type: 'mail-template', start: {} }),
    },
    {
      id: 'mail-add',
      label: 'Add a mailbox…',
      keywords: 'email outlook gmail imap account',
      run: () => s.openDialog({ type: 'mail-add' }),
    },
    ...(s.mail.boxes.length > 0
      ? [
          {
            id: 'mail-group',
            label: 'New group of mailboxes…',
            keywords: 'email mailbox group',
            run: () => s.openDialog({ type: 'mail-group' }),
          },
        ]
      : []),
    ...s.mail.boxes.map<Command>((b) => ({
      id: `mailbox-${b.id}`,
      label: `Open mailbox ${b.name}`,
      keywords: `email ${b.email}`,
      run: () => s.openMail({ mailbox: b.id, folder: null }),
    })),
    {
      id: 'next-unread',
      label: 'Go to the next unread chat',
      shortcut: hk('nextUnread'),
      run: () => s.openNextUnread(),
    },
    { id: 'back', label: 'Go back', shortcut: hk('back'), run: () => s.goBack() },
    { id: 'forward', label: 'Go forward', shortcut: hk('forward'), run: () => s.goForward() },
    {
      id: 'bookmarks',
      label: 'Saved messages',
      shortcut: hk('bookmarks'),
      keywords: 'bookmarks starred',
      run: () => s.openDialog({ type: 'bookmarks' }),
    },
    {
      id: 'reminders',
      label: 'Reminders',
      shortcut: hk('reminders'),
      keywords: 'scheduled later',
      run: () => s.openDialog({ type: 'reminders' }),
    },
    {
      id: 'inbox',
      label: 'Show the whole inbox',
      shortcut: hk('showAll'),
      keywords: 'all chats clear filter',
      run: () => {
        s.setView('inbox')
        s.setTab('all')
        s.setNetworkFilter(null)
        s.setLabelFilter(null)
      },
    },
    ...SHOW.map<Command>(([id, label, tab, hotkey]) => ({
      id: `show-${id}`,
      label,
      shortcut: hotkey && hk(hotkey),
      keywords: 'filter inbox',
      run: () => {
        s.setView('inbox')
        s.setTab(tab)
      },
    })),
    {
      id: 'archive-read',
      label: 'Archive all read chats',
      shortcut: hk('archiveRead'),
      keywords: 'clean tidy',
      run: () => s.archiveRead(),
    },
    {
      id: 'read-all',
      label: 'Mark everything as read',
      shortcut: hk('readAll'),
      run: () => confirmReadAll(s),
    },
    {
      id: 'undo',
      label: 'Undo the last action',
      shortcut: hk('undo'),
      keywords: 'back revert archive send',
      run: () => s.undoLast(),
    },
    {
      id: 'focus',
      label: s.inboxHidden ? 'Show the inbox' : 'Hide the inbox',
      shortcut: hk('focus'),
      keywords: 'focus wide full list sidebar',
      run: () => hotkeyActions.focus(s),
    },
    ...(canSplit()
      ? [
          {
            id: 'split',
            label: 'Split screen',
            shortcut: hk('split'),
            keywords: 'beside two columns pages',
            run: openOther,
          },
        ]
      : []),
    ...(hasPageWindow()
      ? [
          {
            id: 'new-window',
            label: 'New window',
            shortcut: hk('newWindow'),
            keywords: 'screen monitor second detach',
            run: () => hotkeyActions.newWindow(s),
          },
        ]
      : []),
    {
      id: 'private-default',
      label: hidden ? 'Stop reading privately by default' : 'Read privately by default',
      keywords: 'incognito private every chat receipts typing hidden',
      run: () => {
        s.setPrivateByDefault(!hidden)
        s.showToast(
          hidden
            ? 'Others can see when you read and type, except in chats you read privately'
            : 'Reading privately by default: no read receipts, no typing',
          { tone: 'done' },
        )
      },
    },
    {
      id: 'theme',
      label: dark ? 'Switch to light mode' : 'Switch to dark mode',
      shortcut: hk('theme'),
      keywords: 'theme appearance',
      run: s.toggleTheme,
    },
    {
      id: 'panel',
      label: s.panelOpen && !s.side ? 'Hide details' : 'Show details',
      shortcut: hk('panel'),
      keywords: 'panel sidebar contact',
      run: () => hotkeyActions.panel(s),
    },
    {
      id: 'text-bigger',
      label: 'Larger text',
      keywords: 'zoom size',
      shortcut: hk('zoomIn'),
      run: () => hotkeyActions.zoomIn(s),
    },
    {
      id: 'text-smaller',
      label: 'Smaller text',
      keywords: 'zoom size',
      shortcut: hk('zoomOut'),
      run: () => hotkeyActions.zoomOut(s),
    },
    {
      id: 'text-reset',
      label: 'Normal text size',
      keywords: 'zoom reset',
      shortcut: hk('zoomReset'),
      run: () => hotkeyActions.zoomReset(s),
    },
    {
      id: 'lock',
      label: useLock.getState().on ? 'Lock Atrium' : 'Set a passcode…',
      keywords: 'lock passcode password pin security away screen',
      shortcut: hk('lock'),
      run: () => hotkeyActions.lock(s),
    },
    {
      id: 'privacy-screen',
      label: s.prefs.privacyScreen
        ? 'Stop hiding Atrium when it is not in front'
        : 'Hide Atrium when it is not in front',
      keywords: 'privacy blur screen share sharing presentation meeting',
      run: () => {
        s.setPref('privacyScreen', !s.prefs.privacyScreen)
        s.showToast(
          s.prefs.privacyScreen
            ? 'Atrium stays readable in the background'
            : 'Atrium is blurred while another window is in front',
          { tone: 'done' },
        )
      },
    },
    {
      id: 'quiet-hours',
      label: s.prefs.quietHours ? 'Turn quiet hours off' : 'Turn quiet hours on',
      keywords: 'do not disturb night sleep schedule',
      run: () => {
        s.setPref('quietHours', !s.prefs.quietHours)
        s.showToast(
          s.prefs.quietHours
            ? 'Quiet hours are off'
            : `Quiet every day from ${s.prefs.quietFrom} to ${s.prefs.quietTo}`,
          { tone: 'done' },
        )
      },
    },
    {
      id: 'quiet-1h',
      label: 'Pause notifications for 1 hour',
      keywords: 'do not disturb quiet',
      run: () => s.setPref('quietUntil', now + 3_600_000),
    },
    {
      id: 'quiet-off',
      label:
        s.prefs.quietUntil === 0
          ? 'Pause notifications until I turn them on'
          : 'Turn notifications back on',
      keywords: 'do not disturb quiet',
      run: () => s.setPref('quietUntil', s.prefs.quietUntil === 0 ? -1 : 0),
    },
    {
      id: 'today',
      label: 'Today',
      shortcut: hk('today'),
      keywords: 'overview agenda reminders unanswered waiting planned',
      run: () => s.setView('today'),
    },
    {
      id: 'calendar',
      label: 'Calendar',
      keywords: 'agenda week month appointments meetings events google outlook icloud infaris',
      shortcut: hk('calendar'),
      run: () => s.setView('calendar'),
    },
    {
      id: 'calendar-new',
      label: 'New event…',
      keywords: 'calendar agenda appointment meeting add',
      shortcut: hk('newEvent'),
      run: newEventToday,
    },
    {
      id: 'calendar-next',
      label: 'Open the next event',
      keywords: 'calendar agenda appointment meeting join now',
      shortcut: hk('nextEvent'),
      run: () => void openNextEvent(),
    },
    {
      id: 'free-time',
      label: 'Find free time',
      keywords: 'calendar agenda available availability slots plan appointment',
      run: () => s.openDialog({ type: 'calendar-free' }),
    },
    {
      id: 'calls',
      label: 'Calls',
      shortcut: hk('calls'),
      keywords: 'phone video missed history ring',
      run: () => s.setView('calls'),
    },
    {
      id: 'communities',
      label: 'Communities',
      shortcut: hk('communities'),
      keywords: 'whatsapp community groups',
      run: () => s.setView('communities'),
    },
    {
      id: 'all-files',
      label: 'Photos, files and links of all chats',
      shortcut: hk('allFiles'),
      keywords: 'shared media pictures documents download everything',
      run: () => s.setView('files'),
    },
    {
      id: 'ask',
      label: 'Ask your messages…',
      shortcut: hk('ask'),
      keywords: 'ai question answer find summary search',
      run: () => useStore.setState({ view: 'ask', askIn: null }),
    },
    {
      id: 'stats',
      label: 'Numbers and Wrapped',
      shortcut: hk('stats'),
      keywords: 'stats statistics count year',
      run: () => s.setView('stats'),
    },
    {
      id: 'add-account',
      label: 'Add an account…',
      keywords: 'connect network login whatsapp',
      run: () => s.setView('add-account'),
    },
    {
      id: 'move-accounts',
      label: 'Bring accounts over from Beeper or another app…',
      keywords: 'import switch migrate transfer move texts franz ferdium',
      run: () => s.setView('move-accounts'),
    },
    {
      id: 'settings',
      label: 'Settings',
      shortcut: hk('settings'),
      keywords: 'preferences',
      run: () => s.openSettings(),
    },
    ...SETTINGS.map<Command>(([section, label]) => ({
      id: `settings-${section}`,
      label: `Settings: ${label}`,
      keywords: 'preferences',
      run: () => s.openSettings(section),
    })),
    {
      id: 'shortcuts',
      label: 'Keyboard shortcuts',
      shortcut: '?',
      keywords: 'keys help',
      run: () => s.openDialog({ type: 'shortcuts' }),
    },
  ]
  const connected = new Set(Object.values(s.accounts).map((a) => a.network))
  for (const id of connected) {
    const name = networkInfo(s.networks, id).name
    commands.push({
      id: `network-${id}`,
      label: `Show only ${name}`,
      keywords: 'network filter',
      run: () => s.setNetworkFilter(id),
    })
    const several = Object.values(s.accounts).filter((a) => a.network === id)
    if (several.length < 2) continue
    for (const account of several) {
      commands.push({
        id: `account-${account.id}`,
        label: `Show only ${viaName(s.accounts, account.id, name)}`,
        keywords: 'account network filter',
        run: () => s.setNetworkFilter(id, account.id),
      })
    }
  }
  for (const label of Object.values(s.labels)) {
    commands.push({
      id: `label-${label.id}`,
      label: `Show label ${label.name}`,
      keywords: 'filter tag',
      run: () => s.setLabelFilter(label.id),
    })
  }
  const own = new Set(commands.map((c) => c.id))
  // In a browser mail can be off, and a mailbox is added on the computer. So are accounts of another app.
  const shown = isWebVersion
    ? commands.filter(
        (c) =>
          c.id !== 'move-accounts' &&
          c.id !== 'mail-add' &&
          (mailHere() || !c.id.startsWith('mail-')),
      )
    : commands
  return [...shown, ...appearanceCommands.filter((c) => !own.has(c.id))]
}

export const foldName = (v: string): string =>
  v
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()

/** A space marks each word start, including the first one. */
export const indexName = (name: string): string => ' ' + foldName(name).replace(/[\s.@/_-]+/g, ' ')

/** The words of the last query: one keystroke asks about thousands of names with the same one. */
let asked = { query: '', words: [] as string[] }

function prefixes(query: string): string[] {
  if (query !== asked.query) {
    const words = foldName(query)
      .split(/\s+/)
      .filter(Boolean)
      .map((w) => ' ' + w)
    asked = { query, words }
  }
  return asked.words
}

/** Every word of the query has to start a word of the text. */
export function matches(query: string, text: string): boolean {
  const index = indexName(text)
  return prefixes(query).every((p) => index.includes(p))
}

/** The palette only needs the first few matches, in the order of the inbox or network. */
export function firstMatches<T extends { index: string }>(
  list: T[],
  query: string,
  limit: number,
): T[] {
  const found: T[] = []
  if (!query) return found
  const words = prefixes(query)
  for (const entry of list) {
    if (words.every((p) => entry.index.includes(p))) found.push(entry)
    if (found.length === limit) break
  }
  return found
}
