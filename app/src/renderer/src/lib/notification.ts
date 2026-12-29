import type { Chat, ChatKind, Message, NewReaction, ReactionPreview } from '@/api/types'
import { displayName } from './files'
import { tcore, td } from './i18n'
import { oneLineText } from './oneLine'
import { isOneEmoji } from './quick'

function attachment(message: Message): string {
  const [a] = message.attachments
  if (!a) return 'New message'
  const text = message.text.replace(/\s+/g, ' ').trim()
  if (a.kind === 'sticker') return `🙂 ${text || 'Sticker'}`
  if (a.gif) return `🎞️ ${text || 'GIF'}`
  if (a.kind === 'image') {
    const n = message.attachments.length
    const photos = n > 1 && message.attachments.every((x) => x.kind === 'image')
    return `📷 ${text || (photos ? `${n} photos` : 'Photo')}`
  }
  if (a.kind === 'video') return `🎥 ${text || 'Video'}`
  if (a.voice) {
    const s = Math.floor((a.duration_ms ?? 0) / 1000)
    const long = s > 0 ? ` (${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')})` : ''
    const voice = 'Voice message'
    return `🎤 ${text || voice + long}`
  }
  if (a.kind === 'audio') return `🎵 ${text || 'Audio'}`
  return `📎 ${text || displayName(a.name) || 'File'}`
}

/** A message in one line, also when it has no text. core/internal/push says the same in a browser. */
export function summary(message: Message, preview: boolean): string {
  if (message.call) return `📞 ${td(message.text)}`
  if (!preview) return 'New message'
  if (message.poll) return `📊 ${message.poll.question}`
  if (message.location) return `📍 ${message.location.name || 'Location'}`
  if (message.contacts?.[0]) return `👤 ${message.contacts[0].name || 'Contact'}`
  if (message.attachments.length > 0) return attachment(message)
  return tcore(message.text.replace(/\s+/g, ' ').trim()) || 'New message'
}

/** The address of the photo or sticker of a message, when it is here already. */
export function sentPhoto(message: Message): string | undefined {
  if (message.kind === 'view_once') return undefined
  return message.attachments.find(
    (a) => (a.kind === 'image' || a.kind === 'sticker') && a.url && !a.state,
  )?.url
}

/**
 * The title of a notification: the chat and the way it came in, such as "Sanne · WhatsApp · Work".
 * A long name is cut, so that the network still shows.
 */
export function notificationTitle(chat: Chat, via: string, word = ''): string {
  const signs = [...displayName(chat.title).trim()]
  const name = signs.length > 50 ? `${signs.slice(0, 50).join('')}…` : signs.join('')
  return [name, via, word].filter(Boolean).join(' · ')
}

/** The body of a notification. In a group it starts with who wrote, since the title is the group. */
export function notificationText(message: Message, chat: Chat, preview: boolean): string {
  const text = summary(message, preview)
  const name = displayName(message.sender.name).trim()
  // Without a name, or when it writes as the chat itself, the title says enough.
  if (chat.kind === 'dm' || message.call || !name || name === displayName(chat.title).trim())
    return text
  return `${name}: ${text}`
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
  const text = oneLineText(reaction.text)
  const emoji = isOneEmoji(reaction.key) ? `${reaction.key} ` : ''
  if (reaction.is_me)
    return `${emoji}${text ? `You reacted to “${text}”` : 'You reacted to a message'}`
  const name = kind === 'dm' ? '' : (displayName(reaction.sender_name).trim().split(' ')[0] ?? '')
  return `${name && `${name}: `}${emoji}${text ? `Reacted to “${text}”` : 'Reacted to a message'}`
}
