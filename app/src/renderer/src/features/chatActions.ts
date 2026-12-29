import {
  AppWindow,
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Clock,
  Mail,
  MailOpen,
  Pin,
  PinOff,
  type LucideIcon,
} from 'lucide-react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { Chat, Message } from '@/api/types'
import { downloadBlob, displayName, fileName } from '@/lib/files'
import type { HotkeyId } from '@/lib/hotkeys'
import type { Conversation } from '@/lib/merge'
import { gist } from '@/lib/moments'
import { networkInfo } from '@/lib/networks'
import type { ChatAction } from '@/lib/quick'
import { isPane, type Place } from '@/lib/page'
import { PHONE_WIDTH, isTouch } from '@/lib/screen'
import { MIN_PANE, paneId, splitHost } from '@/lib/split'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { openChatWindow, openPageWindow } from '@/web/ownWindow'
import { useHasAi } from '@/lib/helper'
import { errorMessage } from './dialogs/kit'
import { isViewOnce } from './thread-parts/ViewOnce'

const HOUR = 3_600_000

/** What one conversation can do depends on what its networks allow. */
export function can(c: Conversation, cap: 'leave' | 'block' | 'report'): boolean {
  return c.chats.some((chat) => chat.capabilities[cap])
}

/** Opens the chat with a person, and makes it first when there is none yet. False when that fails. */
export async function openPersonChat(accountId: string, personId: string): Promise<boolean> {
  const { adoptChats, openChat, showToast } = useStore.getState()
  try {
    const chat = await getClient().startChat(accountId, personId)
    adoptChats([chat])
    openChat(chat.id)
    return true
  } catch (e) {
    showToast(errorMessage(e, 'Could not start that chat'), { tone: 'error' })
    return false
  }
}

/** Whether someone else wrote this in a group, so that there is a private chat to answer in. */
export function canReplyPrivately(m: Message, chat: Chat | undefined): boolean {
  // A channel you only read posts under its own name.
  const people = chat?.kind === 'group' || (chat?.kind === 'channel' && !chat.read_only)
  return people && !m.sender.is_me && !!m.sender.id && !m.deleted && !isViewOnce(m)
}

/** The message as a quote in the text, for a network that cannot quote from another chat. */
export function quoteText(m: Message): string {
  const text = displayName(m.text).trim() || gist(m)
  const short = text.length > QUOTE_LENGTH ? `${text.slice(0, QUOTE_LENGTH - 1).trimEnd()}…` : text
  return `${short.replace(/^/gm, '> ')}\n\n`
}
const QUOTE_LENGTH = 300

/** Answers a message from a group in the private chat with who wrote it. */
export async function replyPrivately(m: Message): Promise<void> {
  const { adoptChats, openChat, showToast } = useStore.getState()
  let chat: Chat
  try {
    chat = await getClient().startChat(m.account_id, m.sender.id)
  } catch (e) {
    showToast(errorMessage(e, 'Could not start that chat'), { tone: 'error' })
    return
  }
  adoptChats([chat])
  openChat(chat.id)
  const s = useStore.getState()
  // The answer belongs to the private chat, whatever chat the quote is from.
  if (chat.capabilities.reply_privately) return s.setReplyTo({ ...m, chat_id: chat.id })
  if (s.activeKey) s.setDraft(s.activeKey, quoteText(m) + (s.drafts[s.activeKey]?.text ?? ''))
}

export function openOwnWindow(c: Conversation): void {
  if (isWebVersion) openChatWindow(c.key)
  else window.atrium?.openChatWindow(c.key)
}

/** Another window with any page of Atrium. */
export function openInWindow(place: Place): void {
  if (isWebVersion) openPageWindow(place)
  else window.atrium?.openPageWindow?.(place)
}

/** The window itself, also from one of its panes. */
const wholeWindow = (): Window => (isPane ? window.parent : window)

/** Whether pages can stand beside each other here: not in a window for one chat, and not on a phone. */
export const canSplit = (): boolean =>
  !useStore.getState().soloKey &&
  !!splitHost() &&
  !(isWebVersion && isTouch()) &&
  wholeWindow().innerWidth >= 2 * MIN_PANE

export const openBeside = (place: Place): void => splitHost()?.openBeside(place, paneId())

/** What goes beside this page when nobody says what: the mail beside the chats, and else the chats. */
export function openOther(): void {
  const s = useStore.getState()
  openBeside({ view: s.view === 'inbox' && s.mail.boxes.length > 0 ? 'mail' : 'inbox' })
}

/** A phone or tablet has no windows beside each other. */
export const hasOwnWindow = (): boolean =>
  isWebVersion
    ? !isTouch() && wholeWindow().innerWidth > PHONE_WIDTH
    : !!window.atrium?.openChatWindow

/** Whether that window can show any page. An older desktop shell only has it for a chat. */
export const hasPageWindow = (): boolean =>
  hasOwnWindow() &&
  !useStore.getState().soloKey &&
  (isWebVersion || !!window.atrium?.openPageWindow)

/** Opens the page for questions, about one conversation only. */
export const askAbout = (c: Pick<Conversation, 'title' | 'chatIds'>): void =>
  useStore.setState({ view: 'ask', askIn: { title: c.title, chatIds: c.chatIds } })

/**
 * True once an AI service key is stored, so "Summarise" is only offered when it can work. A model
 * on this computer, such as Ollama, needs no key.
 */
export function useAiReady(): boolean {
  return useHasAi() ?? false
}

export function muteFor(c: Conversation, hours: number | null): void {
  const until = hours === null ? -1 : Date.now() + hours * HOUR
  const { patchChats, showToast } = useStore.getState()
  void patchChats(c.chatIds, { muted_until: until, mentions_only: false })
  showToast(hours === null ? `${c.title} is muted` : `${c.title} is muted for ${label(hours)}`, {
    tone: 'done',
  })
}

function label(hours: number): string {
  if (hours < 24) return hours === 1 ? '1 hour' : `${hours} hours`
  return hours === 24 ? '1 day' : `${hours / 24} days`
}

/** Gives every chat of a conversation these labels. */
export async function setLabels(chatIds: readonly string[], ids: string[]): Promise<void> {
  const updated = await Promise.all(chatIds.map((id) => getClient().setChatLabels(id, ids)))
  useStore.setState((s) => ({
    chats: { ...s.chats, ...Object.fromEntries(updated.map((c) => [c.id, c])) },
  }))
}

/** Puts one label on a conversation, or takes it off. */
export async function toggleLabel(c: Conversation, id: string): Promise<void> {
  const ids = c.labels.includes(id) ? c.labels.filter((x) => x !== id) : [...c.labels, id]
  try {
    await setLabels(c.chatIds, ids)
  } catch (e) {
    const { showToast } = useStore.getState()
    showToast(errorMessage(e, 'Could not change the labels. Try again.'), { tone: 'error' })
  }
}

export function unmute(c: Conversation): void {
  void useStore.getState().patchChats(c.chatIds, { muted_until: null, mentions_only: false })
}

export function onlyMentions(c: Conversation, on: boolean): void {
  void useStore.getState().patchChats(c.chatIds, { mentions_only: on, muted_until: null })
}

export const isMentionsOnly = (c: Conversation): boolean =>
  c.kind !== 'dm' && c.chats.every((chat) => chat.mentions_only)

export function toggleRead(c: Conversation): void {
  const s = useStore.getState()
  if (c.unread > 0) s.markConversationRead(c.key)
  else s.markUnread(c.key)
}

export function toggleLater(c: Conversation): void {
  const s = useStore.getState()
  if (c.snoozedUntil !== null) s.unsnooze(c.key)
  else s.openDialog({ type: 'snooze', key: c.key })
}

/** What an action would do to this chat now: a chat in the archive is moved back, and so on. */
export function chatActionLook(
  c: Conversation,
  action: ChatAction,
): { label: string; icon: LucideIcon; hotkey?: HotkeyId } {
  switch (action) {
    case 'read':
      return c.unread > 0
        ? { label: 'Mark as read', icon: MailOpen, hotkey: 'unread' }
        : { label: 'Mark as unread', icon: Mail, hotkey: 'unread' }
    case 'archive':
      return c.archived
        ? { label: 'Move to inbox', icon: ArchiveRestore, hotkey: 'archive' }
        : { label: 'Archive', icon: Archive, hotkey: 'archive' }
    case 'pin':
      return c.pinned
        ? { label: 'Unpin', icon: PinOff, hotkey: 'pin' }
        : { label: 'Pin to the top', icon: Pin, hotkey: 'pin' }
    case 'mute':
      return c.muted || isMentionsOnly(c)
        ? { label: 'Unmute', icon: Bell, hotkey: 'mute' }
        : { label: 'Mute', icon: BellOff, hotkey: 'mute' }
    case 'later':
      return c.snoozedUntil !== null
        ? { label: 'Bring back now', icon: Clock }
        : { label: 'Remind me later', icon: Clock, hotkey: 'later' }
    case 'window':
      return { label: 'Open in own window', icon: AppWindow, hotkey: 'window' }
  }
}

/** The same in one word, for a narrow button. */
export function chatActionWord(c: Conversation, action: ChatAction): string {
  switch (action) {
    case 'read':
      return c.unread > 0 ? 'Read' : 'Unread'
    case 'archive':
      return c.archived ? 'Move to inbox' : 'Archive'
    case 'pin':
      return c.pinned ? 'Unpin' : 'Pin'
    case 'mute':
      return c.muted || isMentionsOnly(c) ? 'Unmute' : 'Mute'
    case 'later':
      return 'Later'
    case 'window':
      return 'Window'
  }
}

export function runChatAction(c: Conversation, action: ChatAction): void {
  const s = useStore.getState()
  switch (action) {
    case 'read':
      return toggleRead(c)
    case 'archive':
      return c.archived ? s.unarchive(c.key) : s.archive(c.key)
    case 'pin':
      return s.togglePin(c.key)
    case 'mute':
      return isMentionsOnly(c) ? unmute(c) : s.toggleMute(c.key)
    case 'later':
      return toggleLater(c)
    case 'window':
      if (hasOwnWindow()) openOwnWindow(c)
  }
}

/** Saves the conversation as a file; a merged conversation gives one file per network. */
export async function exportConversation(c: Conversation, format: 'txt' | 'json'): Promise<void> {
  const { networks, showToast } = useStore.getState()
  try {
    for (const chat of c.chats) {
      const blob = await getClient().exportChat(chat.id, format)
      const suffix = c.chats.length > 1 ? ` ${networkInfo(networks, chat.network).name}` : ''
      downloadBlob(blob, fileName(`${c.title}${suffix}`, format))
    }
    showToast(`Saved ${c.title} as ${format === 'txt' ? 'text' : 'JSON'}`, { tone: 'done' })
  } catch (error) {
    showToast(errorMessage(error, 'Could not export this chat'), { tone: 'error' })
  }
}

function eachChat(c: Conversation, cap: keyof Chat['capabilities']): Chat[] {
  return c.chats.filter((chat) => chat.capabilities[cap])
}

export function confirmLeave(c: Conversation): void {
  const { openDialog, removeChat } = useStore.getState()
  openDialog({
    type: 'confirm',
    title: `Leave ${c.title}?`,
    text: 'You will stop getting messages from this group. You can only come back if someone adds you again.',
    action: 'Leave group',
    danger: true,
    run: async () => {
      for (const chat of eachChat(c, 'leave'))
        await removeChat(getClient().leaveChat(chat.id), chat.id, `You left ${c.title}`)
    },
  })
}

/** Any chat can go from Atrium. The status updates of everyone together are no chat of their own. */
export const canDelete = (c: Conversation): boolean => c.kind !== 'status'

/** Takes a chat away in Atrium only. */
async function removeHere(id: string): Promise<void> {
  try {
    await getClient().removeChatHere(id)
  } catch (e) {
    // In the browser the computer behind it can have an older version. It must not fall back to
    // deleting: that would also take the chat from the network.
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 405))
      throw new Error('Update Atrium on your computer to remove a chat only there', { cause: e })
    throw e
  }
}

export function confirmDelete(c: Conversation): void {
  const { openDialog, removeChat } = useStore.getState()
  const onNetwork = eachChat(c, 'delete_chat')
  const here =
    'The network keeps the chat, so it stays on your phone. Old messages do not come back.'
  openDialog({
    type: 'confirm',
    title: `Delete ${c.title}?`,
    text: onNetwork.length
      ? 'You cannot undo this.'
      : 'The chat and its messages are removed from Atrium. The network keeps the chat, so it stays on your phone. Old messages do not come back.',
    action: 'Delete chat',
    danger: true,
    choices: onNetwork.length
      ? [
          { id: 'here', label: 'Only from Atrium', text: here },
          {
            id: 'everywhere',
            label: 'Everywhere',
            text:
              onNetwork.length < c.chats.length
                ? 'From Atrium, and from your account on the networks that allow it, so also from your phone.'
                : 'From Atrium and from your account on the network, so also from your phone.',
            also: onNetwork.some((x) => x.capabilities.delete_for_both)
              ? `Also delete it for ${c.title}, where the network can`
              : undefined,
          },
        ]
      : undefined,
    run: async (both, choice) => {
      for (const chat of c.chats) {
        const run =
          choice === 'everywhere' && chat.capabilities.delete_chat
            ? getClient().deleteChat(chat.id, !!both && !!chat.capabilities.delete_for_both)
            : removeHere(chat.id)
        await removeChat(run, chat.id, `Deleted ${c.title}`)
      }
    },
  })
}

export function confirmBlock(c: Conversation, report: boolean): void {
  const { openDialog, changeChat } = useStore.getState()
  const chats = eachChat(c, report ? 'report' : 'block')
  openDialog({
    type: 'confirm',
    title: report ? `Report and block ${c.title}?` : `Block ${c.title}?`,
    text: report
      ? 'They cannot message you any more, and the network is told you reported them.'
      : chats.some((x) => x.capabilities.no_unblock)
        ? 'They cannot message you any more. You can only undo that in the network’s own app.'
        : 'They cannot message you any more. You can unblock them later.',
    action: report ? 'Report and block' : 'Block',
    danger: true,
    run: async () => {
      for (const chat of chats)
        await changeChat(getClient().block(chat.id, true, report), `Blocked ${c.title}`)
    },
  })
}

export function unblock(c: Conversation): void {
  const { changeChat } = useStore.getState()
  for (const chat of c.chats.filter((x) => x.blocked && !x.capabilities.no_unblock))
    void changeChat(getClient().block(chat.id, false), `Unblocked ${c.title}`)
}

export function acceptRequest(c: Conversation): void {
  const { changeChat } = useStore.getState()
  for (const chat of c.chats.filter((x) => x.request))
    void changeChat(getClient().acceptRequest(chat.id), `Accepted ${c.title}`)
}
