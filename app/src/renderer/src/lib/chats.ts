import type { Chat, Label, Message } from '@/api/types'
import { codeIn } from './facts'
import { isLabelQuiet } from './labels'
import { isStatusChat } from './status'

export function isMuted(chat: Chat, now: number): boolean {
  const until = chat.muted_until
  return until === -1 || (typeof until === 'number' && until > now)
}

export function isSnoozed(chat: Chat, now: number): boolean {
  return typeof chat.snoozed_until === 'number' && chat.snoozed_until > now
}

export interface NotifyContext {
  /** The message was not in the store before this event. */
  isNew: boolean
  message: Message
  chat: Chat | undefined
  now: number
  windowFocused: boolean
  enabled: boolean
  /** Channels count like other chats. */
  channels: boolean
  labels: Record<string, Label>
}

const FRESH_MS = 2 * 60_000

/** New, recent, incoming messages in unmuted chats while the window is in the background. */
export function shouldNotify(ctx: NotifyContext): boolean {
  const { message, chat } = ctx
  if (!ctx.enabled || ctx.windowFocused || !ctx.isNew || !chat) return false
  if (message.sender.is_me || message.deleted) return false
  if (message.kind === 'system' || message.kind === 'notice') return false
  // A call that was answered or declined is no news. The same is in core/internal/push.
  if (message.call?.result && message.call.result !== 'missed') return false
  if (isStatusChat(chat) || chat.request || chat.blocked) return false
  if (ctx.now - message.timestamp > FRESH_MS) return false
  // A word or a rule goes above how the chat is set. The same is in core/internal/push.
  if (message.alert) return message.alert.notify === 'always'
  if (chat.low_priority || chat.archived) return false
  if (chat.kind === 'channel' && !ctx.channels) return false
  if (chat.mentions_only && chat.mentions === 0) return false
  if (chat.labels.some((id) => ctx.labels[id] && isLabelQuiet(ctx.labels[id], ctx.now)))
    return false
  return !isMuted(chat, ctx.now)
}

/** A new sign-in code that may go to the clipboard: only a fresh one, written to you alone. */
export function codeToCopy(message: Message, chat: Chat, now: number): string | null {
  if (chat.kind !== 'dm' || chat.request || chat.blocked) return null
  if (message.sender.is_me || message.deleted || now - message.timestamp > FRESH_MS) return null
  return codeIn(message.text)
}

export function unreadBadgeTotal(
  chats: Iterable<Chat>,
  labels: Record<string, Label>,
  now: number,
  channels = false,
): number {
  let total = 0
  for (const chat of chats) {
    if (
      isStatusChat(chat) ||
      (chat.kind === 'channel' && !channels) ||
      chat.archived ||
      chat.request ||
      chat.low_priority ||
      isMuted(chat, now)
    )
      continue
    if (chat.labels.some((id) => labels[id] && isLabelQuiet(labels[id], now))) continue
    total += chat.unread_count
  }
  return total
}
