import type { Message } from '@/api/types'
import { displayName } from '@/lib/files'
import { tcore } from '@/lib/i18n'
import { gist } from '@/lib/moments'
import { formatClock } from '@/lib/time'
import { srcOf } from './save'
import { isViewOnce } from './ViewOnce'

/** Which message a menu is about: who wrote it, when, and the start of what it says. */
export function MenuPreview({
  message: m,
  attachmentId,
}: {
  message: Message
  /** The attachment that was clicked, for a message with more than one. */
  attachmentId?: string
}) {
  const pictures = isViewOnce(m)
    ? []
    : m.attachments.filter((a) => (a.kind === 'image' || a.kind === 'sticker') && !a.state)
  const picture = pictures.find((a) => a.id === attachmentId) ?? pictures[0]
  return (
    <div className="menu-preview">
      {picture && <img src={srcOf(picture, 40)} alt="" draggable={false} />}
      <span className="menu-preview-text">
        <span className="menu-preview-head">
          <b className="truncate">
            {m.sender.is_me ? 'You' : <bdi>{displayName(m.sender.name)}</bdi>}
          </b>
          <time>{formatClock(m.timestamp)}</time>
        </span>
        <span className="menu-preview-body">
          <bdi>{tcore(displayName(gist(m)))}</bdi>
        </span>
      </span>
    </div>
  )
}
