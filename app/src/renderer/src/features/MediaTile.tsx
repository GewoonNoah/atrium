import { Film, Image as ImageIcon, ImageOff, Play } from 'lucide-react'
import { useState } from 'react'
import { getClient } from '@/api/session'
import { td } from '@/lib/i18n'
import type { MediaItem } from '@/store/types'
import { formatDuration } from './thread-parts/format'
import { whyNotHere } from './thread-parts/missing'
import { LateSpinner } from './thread-parts/Placeholder'
import { VideoPoster } from './thread-parts/VideoPoster'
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
  // The address that would not load: another one gets its own chance.
  const [broken, setBroken] = useState('')
  const lost = !a.state && broken === a.url
  const why = a.state ? td(get.error || whyNotHere(a)) : lost ? td('Not available') : ''
  const length = a.kind === 'video' && a.duration_ms ? formatDuration(a.duration_ms) : ''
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
          <LateSpinner />
        </span>
      ) : a.state || lost ? (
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
        <VideoPoster attachment={a} width={160} onError={() => setBroken(a.url)} />
      ) : (
        <img
          src={getClient().mediaUrl(a.url, 160)}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setBroken(a.url)}
        />
      )}
      {a.kind === 'video' && (length || (!a.state && !lost)) && (
        <span className="files-video">
          {!a.state && <Play size={18} aria-hidden="true" />}
          {length && <span>{length}</span>}
        </span>
      )}
    </button>
  )
}
