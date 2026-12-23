import type { Attachment, Message } from '@/api/types'
import { readerName } from '@/lib/files'
import type { MediaItem } from '@/store/types'

/** How the viewer shows something; 'other' only gets a card with what you can do with it. */
export type Stage = 'waiting' | 'image' | 'video' | 'audio' | 'document' | 'other'

/** The pictures that a browser shows by itself, for a photo that was sent as a file. */
const PICTURE = /^image\/(png|jpeg|gif|webp|bmp|avif)$/
const FILM = /^video\/(mp4|webm|ogg)$/

export function stageOf(a: Attachment): Stage {
  if (a.state) return 'waiting'
  if (a.kind === 'image' || a.kind === 'sticker' || PICTURE.test(a.mime)) return 'image'
  if (a.kind === 'video' || FILM.test(a.mime)) return 'video'
  if (a.kind === 'audio' || a.mime.startsWith('audio/')) return 'audio'
  return readerName(a.name, a.name, a.mime) ? 'document' : 'other'
}

export const isVisual = (a: Attachment): boolean => a.kind === 'image' || a.kind === 'video'

/** Refused by the settings or the disk: there is nothing to look at and nothing to wait for. */
const refused = (a: Attachment): boolean => a.state === 'too_large' || a.state === 'low_disk'

/**
 * What the arrows walk through: every photo and video of the chat, or every file. The one that was
 * clicked is always in it.
 */
export function browse(
  messages: Message[],
  message: Message,
  attachment: Attachment,
): { items: MediaItem[]; index: number } {
  const visual = isVisual(attachment)
  const fits = (a: Attachment): boolean => (visual ? isVisual(a) : a.kind === 'file') && !refused(a)
  const items = messages.flatMap((m) =>
    m.deleted ? [] : m.attachments.filter(fits).map((a) => ({ attachment: a, message: m })),
  )
  const same = (i: MediaItem): boolean =>
    i.message.id === message.id &&
    i.attachment.id === attachment.id &&
    i.attachment.retry_ref === attachment.retry_ref
  const index = items.findIndex(same)
  return index < 0 ? { items: [{ attachment, message }], index: 0 } : { items, index }
}
