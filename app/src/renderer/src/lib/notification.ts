import type { Chat, ChatKind, Message, NewReaction, ReactionPreview } from '@/api/types'
import { displayName } from './files'
import { tcore, td } from './i18n'
import { isOneEmoji } from './quick'

function summary(message: Message, preview: boolean): string {
  if (message.call) return td(message.text)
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

/** The line of a chat in the list when a reaction is the last thing that happened. */
export function reactionLine(reaction: ReactionPreview, kind: ChatKind): string {
  const text = tcore(reaction.text.replace(/\s+/g, ' ').trim())
  const emoji = isOneEmoji(reaction.key) ? `${reaction.key} ` : ''
  if (reaction.is_me)
    return `${emoji}${text ? `You reacted to “${text}”` : 'You reacted to a message'}`
  const name = kind === 'dm' ? '' : (displayName(reaction.sender_name).trim().split(' ')[0] ?? '')
  return `${name && `${name}: `}${emoji}${text ? `Reacted to “${text}”` : 'Reacted to a message'}`
}
