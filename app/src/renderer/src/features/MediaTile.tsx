import { Film, Image as ImageIcon, ImageOff, Play } from 'lucide-react'
import { getClient } from '@/api/session'
import { td } from '@/lib/i18n'
import type { MediaItem } from '@/store/types'
import { formatDuration } from './thread-parts/format'
import { whyNotHere } from './thread-parts/missing'
import { useFetch, useFetchWhenSeen } from './useFetch'

/**
 * A photo or video in a grid. One that is not here yet keeps its place and comes in when it is in
 * view; a press opens the viewer, which fetches it too.
 */
export function MediaTile({
  item: { attachment: a, message },
  label,
  onOpen,
}: {
  item: MediaItem
  label: string
  onOpen: () => void
}) {
  const get = useFetch(message, a)
  const { place, waits } = useFetchWhenSeen<HTMLButtonElement>(a, get)
  const coming = waits || a.state === 'queued' || get.asking
  const why = a.state ? td(get.error || whyNotHere(a, message.network)) : ''
  return (
    <button
      ref={place}
      type="button"
      aria-label={why ? `${label}. ${why}` : label}
      title={coming ? undefined : why || undefined}
      aria-busy={coming || undefined}
      onClick={onOpen}
    >
      {coming ? (
        <span className="files-waiting">
          <span className="spinner" aria-hidden="true" />
        </span>
      ) : a.state ? (
        <span className="files-waiting">
          {a.state !== 'on_demand' ? (
            <ImageOff size={18} aria-hidden="true" />
          ) : a.kind === 'video' ? (
            <Film size={18} aria-hidden="true" />
          ) : (
            <ImageIcon size={18} aria-hidden="true" />
          )}
        </span>
      ) : a.kind === 'video' ? (
        <span className="files-video">
          <Play size={18} aria-hidden="true" />
          {a.duration_ms ? <span>{formatDuration(a.duration_ms)}</span> : null}
        </span>
      ) : (
        <img src={getClient().mediaUrl(a.url, 160)} alt="" loading="lazy" draggable={false} />
      )}
    </button>
  )
}
