import { UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { NetworkID } from '@/api/types'
import { getClient } from '@/api/session'
import { avatarColor, initials } from '@/lib/colors'
import { useStore } from '@/store'
import { NetworkBadge } from './NetworkBadge'

interface Props {
  name: string
  /** Stable value that picks the background colour, so a rename keeps the colour. */
  seed?: string
  url?: string
  size?: number
  networks?: NetworkID[]
  /** Makes a photo a button that shows it large. Not for use inside another button. */
  zoom?: boolean
}

/** Network logos grow with the avatar but stay small enough to leave the face free. */
const badgeSize = (avatar: number): number => Math.min(24, Math.max(14, Math.round(avatar * 0.45)))

/**
 * When avatars failed to load, so a row that scrolls back in does not retry them at once. After a
 * while they get another chance: Atrium fetches photos again of which the file is gone.
 */
const failedUrls = new Map<string, number>()
const RETRY_AFTER = 60_000

export function Avatar({ name, seed, url, size = 40, networks, zoom }: Props) {
  const [, redraw] = useState(0)
  const failedAt = url ? failedUrls.get(url) : undefined
  const src = url && failedAt === undefined ? getClient().mediaUrl(url, size) : null
  useEffect(() => {
    if (!url || failedAt === undefined) return
    const timer = setTimeout(
      () => {
        if (failedUrls.get(url) === failedAt) failedUrls.delete(url)
        redraw((n) => n + 1)
      },
      Math.max(0, failedAt + RETRY_AFTER - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [url, failedAt])
  const content = (
    <>
      <span
        className={src ? 'avatar-face' : 'avatar-face plain'}
        style={{
          backgroundColor: src ? undefined : avatarColor(seed ?? name),
          fontSize: Math.round(size * 0.38),
        }}
      >
        {src ? (
          <img
            src={src}
            alt=""
            draggable={false}
            loading="lazy"
            decoding="async"
            onError={() => {
              if (url) failedUrls.set(url, Date.now())
              redraw((n) => n + 1)
            }}
          />
        ) : (
          (initials(name) ?? <UserRound size={Math.round(size * 0.52)} strokeWidth={2} />)
        )}
      </span>
      {networks && networks.length > 0 && (
        <span className="avatar-badges">
          {networks.slice(0, 3).map((id) => (
            <NetworkBadge key={id} id={id} size={badgeSize(size)} />
          ))}
        </span>
      )}
    </>
  )
  const box = { width: size, height: size }
  if (zoom && url && src)
    return (
      <button
        type="button"
        className="avatar avatar-zoom"
        style={box}
        aria-label={`View photo of ${name}`}
        title="View photo"
        onClick={() => useStore.getState().setLightbox({ photo: { name, url } })}
      >
        {content}
      </button>
    )
  return (
    <span className="avatar" style={box} aria-hidden="true">
      {content}
    </span>
  )
}
