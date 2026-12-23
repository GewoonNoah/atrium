import type { Chat, Message, NewReaction } from '@/api/types'
import { displayName } from './files'
import { isOneEmoji } from './quick'

function summary(message: Message, preview: boolean): string {
  if (!preview) return 'New message'
  if (message.text) return message.text
  if (message.poll) return `Poll: ${message.poll.question}`
  if (message.location) return 'Shared a location'
  if (message.attachments[0]?.voice) return 'Voice message'
  return message.attachments.length > 0 ? 'Sent an attachment' : 'New message'
}

/** The body of a notification. In a group it starts with who wrote, since the title is the group. */
export function notificationText(message: Message, chat: Chat, preview: boolean): string {
  const text = summary(message, preview)
  const sender = displayName(message.sender.name).trim()
  // In a direct chat, and in a channel that writes as itself, the title is the sender already.
  if (chat.kind === 'dm' || !sender || sender === displayName(chat.title).trim()) return text
  return `${sender}: ${text}`
}

/** The body of the notification about a reaction to your message. */
export function reactionText(reaction: NewReaction, chat: Chat, preview: boolean): string {
  const name = chat.kind === 'dm' ? '' : displayName(reaction.name).trim()
  const text = reaction.message.text.replace(/\s+/g, ' ').trim()
  // Some networks have emoji of their own, which come in as a name or an address.
  const emoji = isOneEmoji(reaction.key) ? `${reaction.key} ` : ''
  const what = preview && text ? `Reacted to “${text}”` : 'Reacted to your message'
  return `${name && `${name}: `}${preview ? emoji : ''}${what}`
}
