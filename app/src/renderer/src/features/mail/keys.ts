import { inAtrium, pageDoesMore, webMailOf, writesHere } from '@/lib/mail'
import { Archive, Clock, Mail, MailOpen, Star } from 'lucide-react'
import type { MailMessage } from '@/api/mail'
import { mailKeyOf, type MailKey } from '@/lib/mailKeys'
import { useStore, type AppState } from '@/store'
import { inboxMail } from '@/store/selectors'
import type { SwipeAction, SwipeSides } from '../SwipeActions'
import { answerMail } from './compose'
import { askSnooze } from './later'

/** On a page the row that has focus is what a key is about; those lists have no cursor. */
const focusedRow = (): string | undefined =>
  document.activeElement?.closest<HTMLElement>('.mail-page [data-mail]')?.dataset.mail

/** The mails that a key or button is about: the selection, or else the open or marked one. */
export function targetMails(s: AppState): readonly string[] {
  if (s.view === 'inbox') {
    const id = inboxMail(s)
    return id ? [id] : []
  }
  const { selected, openId, cursorId } = s.mail
  if (selected.length > 0) return selected
  const id = openId ?? (s.mail.page ? focusedRow() : cursorId)
  return id ? [id] : []
}

/** Read when any of them is unread, and unread when all are read. */
export function toggleUnread(ids: readonly string[]): void {
  const s = useStore.getState()
  const unread = !ids.some((id) => s.mail.messages[id]?.unread)
  // A mail that stays open would be read again at once.
  if (unread && s.mail.openId && ids.includes(s.mail.openId)) s.closeMessageMail()
  void s.markMail(ids, { unread })
}

export function toggleStar(ids: readonly string[]): void {
  const s = useStore.getState()
  void s.markMail(ids, { starred: !ids.every((id) => s.mail.messages[id]?.starred) })
}

/** What a finger that swipes a mail aside brings up. */
export function mailSwipe(m: MailMessage): SwipeSides {
  const ids = [m.id]
  const { mail, moveMail } = useStore.getState()
  const right: SwipeAction[] = [
    {
      id: 'unread',
      label: m.unread ? 'Read' : 'Unread',
      icon: m.unread ? MailOpen : Mail,
      run: () => toggleUnread(ids),
    },
  ]
  const left: SwipeAction[] = [
    {
      id: 'archive',
      label: 'Archive',
      icon: Archive,
      run: () => void moveMail(ids, { role: 'archive' }),
      leaves: true,
    },
  ]
  if (!m.web || pageDoesMore(mail.boxes.find((b) => b.id === m.mailbox_id)))
    right.push({ id: 'star', label: 'Star', icon: Star, run: () => toggleStar(ids) })
  left.push({ id: 'snooze', label: 'Snooze', icon: Clock, run: () => askSnooze(ids) })
  return { left, right }
}

const single = (s: AppState): string | undefined =>
  s.view === 'inbox'
    ? (inboxMail(s) ?? undefined)
    : (s.mail.openId ?? (s.mail.page ? focusedRow() : (s.mail.cursorId ?? s.mail.selected[0])))

const answer = (kind: Parameters<typeof answerMail>[1]) => (s: AppState) => {
  const id = single(s)
  if (id) void answerMail(id, kind)
}

/** Up and down through the rows of a page. */
function step(s: AppState, by: 1 | -1): void {
  if (!s.mail.page) return s.moveMailCursor(by)
  const rows = [...document.querySelectorAll<HTMLElement>('.mail-page [data-line]')]
  const at = rows.findIndex((r) => r === document.activeElement)
  rows[at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + by))]?.focus()
}

export const mailActions: Record<MailKey, (s: AppState) => void> = {
  next: (s) => step(s, 1),
  previous: (s) => step(s, -1),
  open: (s) => {
    if (s.mail.cursorId) s.openMessageMail(s.mail.cursorId)
  },
  archive: (s) => void s.moveMail(targetMails(s), { role: 'archive' }),
  trash: (s) => void s.moveMail(targetMails(s), { role: 'trash' }),
  junk: (s) => void s.moveMail(targetMails(s), { role: 'junk' }),
  reply: answer('reply'),
  replyAll: answer('replyAll'),
  forward: answer('forward'),
  unread: (s) => toggleUnread(targetMails(s)),
  star: (s) => toggleStar(targetMails(s)),
  select: (s) => {
    const id = s.mail.page ? undefined : single(s)
    if (id) s.selectMail(id)
  },
  snooze: (s) => {
    const ids = targetMails(s)
    const back = ids.length > 0 && ids.every((id) => s.mail.messages[id]?.snoozed_until)
    if (back) void s.snoozeMail(ids, 0)
    else askSnooze(ids)
  },
  about: (s) => {
    if (s.mail.openId) useStore.setState((x) => ({ mail: { ...x.mail, about: !x.mail.about } }))
  },
  compose: (s) => void s.startMail({}),
  search: (s) => {
    const field = (): HTMLInputElement | null => document.querySelector('[data-mail-search]')
    if (field()) return field()?.select()
    // Not every page has one; the list of all inboxes does, once it is there.
    s.openMail({ mailbox: null, folder: null })
    requestAnimationFrame(() => requestAnimationFrame(() => field()?.select()))
  },
  inbox: (s) => s.openMail({ mailbox: null, folder: null }),
  today: (s) => s.openMailPage('today'),
  snoozed: (s) => s.openMailPage('snoozed'),
  outbox: (s) => s.openMailPage('outbox'),
  waiting: (s) => s.openMailPage('waiting'),
  files: (s) => s.openMailPage('files'),
  rules: (s) => s.openMailPage('rules'),
  newsletters: (s) => s.openMailPage('newsletters'),
}

/** Keys that also make sense while the page of a web mailbox is on screen. */
const ANYWHERE = new Set<MailKey>([
  'compose',
  'inbox',
  'today',
  'snoozed',
  'outbox',
  'waiting',
  'files',
  'rules',
  'newsletters',
])

let last: { combo: string; at: number; moved: boolean } | null = null

/** Runs the action of a key in the mail screen; false when it has none there. */
export function onMailKey(combo: string, target: EventTarget | null): boolean {
  const s = useStore.getState()
  const before = last && { combo: last.combo, ago: Date.now() - last.at }
  const moved = !!last?.moved
  const action = mailKeyOf(combo, s.prefs.hotkeys, before)
  last = { combo, at: Date.now(), moved: action === 'next' || action === 'previous' }
  if (!action) return false
  const box = s.mail.boxes.find((b) => b.id === s.mail.view.mailbox)
  const web = !s.mail.page && !!box && !inAtrium(box, s.mail.view)
  if (web && !ANYWHERE.has(action)) return false
  const el = target instanceof HTMLElement ? target : null
  // Enter presses the button that has focus, unless someone just walked through the list.
  if (combo === 'enter' && !moved && el?.closest('button, a') && !el.closest('.mail-row'))
    return false
  // Arrows scroll what they are in, unless that is the list.
  if (
    combo.startsWith('arrow') &&
    el &&
    el !== document.body &&
    !el.closest('.mail-list, [data-line]')
  )
    return false
  mailActions[action](s)
  return true
}

/** What a key can do with one mail between the chats; moving around is up to the inbox there. */
const IN_INBOX = new Set<MailKey>([
  'archive',
  'trash',
  'junk',
  'reply',
  'replyAll',
  'forward',
  'unread',
  'star',
  'snooze',
  'about',
])

/** Runs the action of a key on the mail that is open or marked in the inbox; false without one. */
export function onInboxMailKey(combo: string): boolean {
  const s = useStore.getState()
  if (s.selected.length > 0 || !inboxMail(s)) return false
  const action = mailKeyOf(combo, s.prefs.hotkeys)
  if (!action || !IN_INBOX.has(action)) return false
  // An answer is written beside the list, so the mail comes there first. In Gmail on the web it is
  // written in the page.
  const id = inboxMail(s)
  const web = id ? webMailOf(id) : null
  const box = web && s.mail.boxes.find((b) => b.id === web.mailbox)
  const here = web && !writesHere(box ?? undefined) ? /^about$/ : /^(reply|replyAll|forward|about)$/
  if (id && here.test(action) && s.mail.openId !== id) s.openInboxMail(id)
  mailActions[action](useStore.getState())
  return true
}

/** Esc goes one step back: selection, writing, search, open mail. */
export function mailBack(): boolean {
  const s = useStore.getState()
  const { selected, composing, openId, view } = s.mail
  if (selected.length > 0) s.clearMailSelection()
  else if (composing) s.closeComposer()
  else if (view.inPage && !s.mail.page) s.backToMailList()
  else if (openId) s.closeMessageMail()
  else if (view.search && !s.mail.page) s.setMailSearch('')
  else return false
  return true
}
