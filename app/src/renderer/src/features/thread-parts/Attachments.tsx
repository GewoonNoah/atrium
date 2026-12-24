import { Film, Image as ImageIcon, ImageOff, MapPin, Play, Sticker } from 'lucide-react'
import { displayName } from '@/lib/files'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Attachment, GeoLocation, LinkPreview, Message } from '@/api/types'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { mapUrl } from '@/lib/location'
import { formatFileSize } from '@/lib/time'
import { useFetch, useFetchWhenSeen } from '../useFetch'
import { isVisual } from '../viewer/kind'
import { FileCard } from './FileCard'
import { isHeic, isLottie } from './fileType'
import { formatDuration } from './format'
import { LARGE, whyNotHere } from './missing'
import { openInViewer } from './open'
import { createArrival } from './pending'
import { LateSpinner, useAppear } from './Placeholder'
import { srcOf } from './save'
import { VideoPoster } from './VideoPoster'
import { VoicePlayer } from './VoicePlayer'

const MAX_W = 420
const MAX_H = 440
/** When to load a photo or video again that did not load, in ms. After that it takes a click. */
const LOAD_AGAIN = [1000, 5000, 20_000]

/** Reserves the final size up front, so loading media never moves the timeline. */
function singleSize(a: Attachment): CSSProperties {
  if (!a.width || !a.height) return { width: 280, aspectRatio: '4 / 3' }
  const scale = Math.min(1, MAX_W / a.width, MAX_H / a.height)
  return {
    width: Math.max(96, Math.round(a.width * scale)),
    aspectRatio: `${a.width} / ${a.height}`,
  }
}

/**
 * The width a photo needs to fill a square cell. A wide photo is cut at the sides, so more of it is
 * needed than the cell is wide; without that it was stretched and looked blurred.
 */
function cellWidth(a: Attachment, cell: number): number {
  const ratio = a.width && a.height ? a.width / a.height : 1.5
  return Math.round(cell * Math.min(3, Math.max(1, ratio)))
}

/** How wide a photo of an album is, as .album-grid in thread.css lays it out. */
export function albumCell(count: number, index: number): number {
  if (count === 2 || count === 4 || (count === 5 && index < 2)) return MAX_W / 2
  return count === 3 && index === 0 ? (MAX_W * 2) / 3 : MAX_W / 3
}

/** The kind of a file is not a picture, whatever the message calls it. */
const isPhotoOrVideo = (a: Attachment): boolean => isVisual(a) && !isHeic(a)

const prefersStill = (): boolean =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** A GIF sent as a video: it moves without sound while it is in view. */
function GifVideo({ src, onError }: { src: string; onError: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = video.current
    if (!el) return
    const watcher = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) el.play().catch(() => undefined)
      else el.pause()
    })
    watcher.observe(el)
    return () => watcher.disconnect()
  }, [])
  return <video ref={video} src={src} muted loop playsInline preload="metadata" onError={onError} />
}

function Photo({ id, src, onError }: { id: string; src: string; onError: () => void }) {
  const appear = useAppear(id || src)
  return (
    <>
      {appear.waiting && <Waiting kind="image" />}
      <img
        className={appear.className}
        src={src}
        alt=""
        loading="lazy"
        draggable={false}
        onLoad={appear.onLoad}
        onError={onError}
      />
    </>
  )
}

/** What stands in the place of a picture until it is there. */
function Waiting({ kind }: { kind: Attachment['kind'] }) {
  const Icon = kind === 'video' ? Film : kind === 'sticker' ? Sticker : ImageIcon
  return (
    <span className="media-waiting" aria-hidden="true">
      <Icon size={22} />
      <LateSpinner />
    </span>
  )
}

function Tile({
  attachment: a,
  message,
  style,
  extra,
  width,
}: {
  attachment: Attachment
  message: Message
  style?: CSSProperties
  extra?: number
  /** The width it is shown at; the viewer still opens the full size. */
  width: number
}) {
  // One failed request says little: the core may be restarting or the network changing.
  const [broken, setBroken] = useState(false)
  const [tries, setTries] = useState(0)
  const pause = broken ? LOAD_AGAIN[tries] : undefined
  useEffect(() => {
    if (pause === undefined) return
    const timer = setTimeout(() => {
      setTries((n) => n + 1)
      setBroken(false)
    }, pause)
    return () => clearTimeout(timer)
  }, [pause])
  const gaveUp = broken && pause === undefined
  const loadAgain = (): void => {
    setTries(0)
    setBroken(false)
  }
  // A GIF stays whole so it keeps moving; a video is not a picture.
  const src = srcOf(a, a.kind === 'image' && a.mime !== 'image/gif' ? width : undefined)
  const video = a.kind === 'video'
  const loops = video && !!a.gif && !prefersStill()
  const gif = a.gif || a.mime === 'image/gif'
  const label = displayName(a.name) || (video ? 'video' : 'photo')
  return (
    <button
      type="button"
      className="media"
      data-attachment={a.id}
      style={style}
      aria-label={gaveUp ? 'Try again' : `Open ${label}`}
      onClick={() => (gaveUp ? loadAgain() : openInViewer(message, a))}
    >
      {gaveUp ? (
        <span className="media-broken">
          <ImageOff size={20} aria-hidden="true" />
          Not available
          <span className="media-again">Try again</span>
        </span>
      ) : broken ? (
        <Waiting kind={a.kind} />
      ) : loops ? (
        <GifVideo src={src} onError={() => setBroken(true)} />
      ) : video ? (
        <VideoPoster attachment={a} width={width} onError={() => setBroken(true)} />
      ) : (
        <Photo id={a.id} src={src} onError={() => setBroken(true)} />
      )}
      {video && !gif && !broken && (
        <span className="media-play">
          <Play size={16} fill="currentColor" aria-hidden="true" />
          {a.duration_ms ? <span>{formatDuration(a.duration_ms)}</span> : null}
        </span>
      )}
      {gif && !broken && <span className="media-tag">GIF</span>}
      {extra ? <span className="media-more">+{extra}</span> : null}
    </button>
  )
}

interface Shot {
  attachment: Attachment
  message: Message
}

const placeOf = ({ attachment, message }: Shot): string =>
  `${message.id}:${message.attachments.indexOf(attachment)}`

/** Opens the large photo or video that was pressed once it is here. */
function useOpenOnArrival(shots: Shot[]): (shot: Shot) => void {
  const [arrival] = useState(createArrival)
  useEffect(() => {
    for (const shot of shots) {
      if (!arrival.take(placeOf(shot), shot.attachment.state)) continue
      // Not over something else that was opened in the meantime.
      if (!useStore.getState().lightbox) openInViewer(shot.message, shot.attachment)
    }
  })
  return (shot) => arrival.press(placeOf(shot))
}

function Grid({ items }: { items: Shot[] }) {
  const ask = useOpenOnArrival(items)
  if (items.length === 1) {
    const { attachment, message } = items[0] as Shot
    return (
      <Tile
        attachment={attachment}
        message={message}
        style={singleSize(attachment)}
        width={Number(singleSize(attachment).width) || MAX_W}
      />
    )
  }
  const shown = items.slice(0, 6)
  return (
    <div className={`album-grid n${shown.length}`}>
      {shown.map(({ attachment: a, message }, i) => (
        <div key={`${message.id}:${i}`} className="cell" data-of={message.id}>
          {a.state ? (
            <NotDownloaded
              attachment={a}
              message={message}
              onFetch={() => ask({ attachment: a, message })}
            />
          ) : isHeic(a) ? (
            <FileCard attachment={a} message={message} />
          ) : (
            <Tile
              attachment={a}
              message={message}
              width={cellWidth(a, albumCell(shown.length, i))}
              extra={i === 5 && items.length > 6 ? items.length - 6 : undefined}
            />
          )}
        </div>
      ))}
    </div>
  )
}

/** Photos and videos of messages that came one after the other, as one picture. */
export function Album({ messages }: { messages: Message[] }) {
  return (
    <Grid
      items={messages.flatMap((message) =>
        message.attachments.map((attachment) => ({ attachment, message })),
      )}
    />
  )
}

/** A photo, video or sticker that is not here: its place, or why it will not come. */
function NotDownloaded({
  attachment: a,
  message,
  onFetch,
}: {
  attachment: Attachment
  message: Message
  onFetch: () => void
}) {
  const get = useFetch(message, a)
  const picture = isPhotoOrVideo(a) || a.kind === 'sticker'
  // An old photo or sticker comes when someone looks at it, which is longer than scrolling past.
  const { place, waits } = useFetchWhenSeen<HTMLDivElement>(a, get)
  const box = a.kind === 'sticker' ? { width: 140, height: 140 } : singleSize(a)
  if (picture && a.state === 'gone') {
    const why = whyNotHere(a)
    return (
      <div className="media media-gone" style={box} role="img" aria-label={why}>
        <ImageOff size={22} aria-hidden="true" />
        <span>{why}</span>
      </div>
    )
  }
  const small = picture && !(a.size && a.size > LARGE)
  // Keep the place of what comes in a moment, so the chat does not jump.
  if (small && (waits || a.state === 'queued')) {
    return (
      <div ref={place} className="tile-coming" style={box} role="status" aria-label="Downloading…">
        <Waiting kind={a.kind} />
        {a.kind === 'video' && a.duration_ms ? (
          <span className="media-play">
            {a.size ? <span>{formatFileSize(a.size)}</span> : null}
            <span>{formatDuration(a.duration_ms)}</span>
          </span>
        ) : null}
      </div>
    )
  }
  return <FileCard attachment={a} message={message} onFetch={picture ? onFetch : undefined} />
}

/** A voice message or other recording: the player, also while it is not here. */
function Recording({
  attachment: a,
  message,
  open,
}: {
  attachment: Attachment
  message: Message
  open: boolean
}) {
  const get = useFetch(message, a)
  const { place, waits } = useFetchWhenSeen<HTMLDivElement>(a, get)
  const here = !a.state
  // The size says why a large one did not come by itself.
  const size = a.state === 'on_demand' && a.size && a.size > LARGE ? formatFileSize(a.size) : ''
  const why = here || a.state === 'queued' ? '' : whyNotHere(a)
  const gone = a.state === 'gone'
  const again = !here && !gone && a.state !== 'on_demand' && a.state !== 'queued' && !!a.retry_ref
  return (
    <div ref={place} className="bubble audio-bubble">
      <VoicePlayer
        src={here ? srcOf(a) : ''}
        away={
          here
            ? undefined
            : {
                coming: waits || a.state === 'queued' || get.asking,
                gone,
                failed: gone || a.state === 'failed' || !!get.error,
                note: get.error || why || size,
                alert: !!get.error,
                fetch: get.fetchIt,
                retry: again && !get.asking ? get.fetchIt : undefined,
              }
        }
        message={here && !a.url.startsWith('blob:') ? message : undefined}
        attachment={a}
        open={open}
        waveform={a.waveform}
        durationMs={a.duration_ms}
        voice={a.voice}
        label={a.voice ? 'Voice message' : displayName(a.name) || 'Audio'}
      />
    </div>
  )
}

function StickerView({ attachment: a }: { attachment: Attachment }) {
  if (isLottie(a)) {
    return (
      <div
        className="sticker sticker-moving"
        data-attachment={a.id}
        role="img"
        aria-label="Moving sticker"
      >
        <Sticker size={32} aria-hidden="true" />
        <span aria-hidden="true">Moving sticker</span>
      </div>
    )
  }
  return (
    <img
      className="sticker"
      data-attachment={a.id}
      src={srcOf(a, 200)}
      alt={displayName(a.name) || 'Sticker'}
      loading="lazy"
      draggable={false}
    />
  )
}

/** Everything attached to a message, in the order people expect: stickers, media, audio, files. */
export function AttachmentList({ message, open }: { message: Message; open: boolean }) {
  const all = message.attachments
  // Recordings and files keep their place when they arrive, so a press on one is remembered.
  const audio = all.filter((a) => a.kind === 'audio')
  const files = all.filter((a) => a.kind === 'file' || isHeic(a))
  const rest = all.filter((a) => !audio.includes(a) && !files.includes(a))
  // Of several photos the ones that are not here keep their place among the others.
  const together = rest.filter(isVisual).length > 1
  const visual = rest.filter((a) => isVisual(a) && (together || !a.state))
  const missing = rest.filter((a) => a.state && !visual.includes(a))
  const stickers = rest.filter((a) => !a.state && a.kind === 'sticker')
  const ask = useOpenOnArrival(all.map((attachment) => ({ attachment, message })))
  return (
    <>
      {missing.map((a, i) => (
        <NotDownloaded
          key={a.retry_ref ?? `missing-${i}`}
          attachment={a}
          message={message}
          onFetch={() => ask({ attachment: a, message })}
        />
      ))}
      {stickers.map((a) => (
        <StickerView key={a.id} attachment={a} />
      ))}
      {visual.length > 0 && <Grid items={visual.map((attachment) => ({ attachment, message }))} />}
      {audio.map((a, i) => (
        <Recording key={`audio-${i}`} attachment={a} message={message} open={open} />
      ))}
      {files.map((a, i) => (
        <FileCard key={`file-${i}`} attachment={a} message={message} />
      ))}
    </>
  )
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const webUrl = (url: string): string | null => {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null
  } catch {
    return null
  }
}

/** A picture narrower than this goes beside the text: stretched over the card it is a blur. */
const SMALL_PICTURE = 200

export function LinkCard({ preview }: { preview: LinkPreview }) {
  const [noImage, setNoImage] = useState(false)
  // A picture without a size in the preview shows what it is once it is here.
  const [narrow, setNarrow] = useState(false)
  const { width, height } = preview
  const small = width ? width < SMALL_PICTURE : narrow
  const href = webUrl(preview.url)
  if (!href || (!preview.title && !preview.description && !preview.image_url)) return null
  return (
    <a
      className={small ? 'link-card side' : 'link-card'}
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      {preview.image_url && !noImage && (
        <img
          src={getClient().mediaUrl(preview.image_url, 360)}
          alt=""
          loading="lazy"
          draggable={false}
          // Keeps the height before the picture is there, so the chat does not jump.
          style={
            small ? undefined : { aspectRatio: width && height ? `${width} / ${height}` : '1.91' }
          }
          onLoad={(e) => setNarrow(e.currentTarget.naturalWidth < SMALL_PICTURE)}
          onError={() => setNoImage(true)}
        />
      )}
      <span className="link-card-text">
        <span className="link-card-site">
          {preview.site_name && preview.site_name !== hostOf(preview.url) && (
            <bdi>{displayName(preview.site_name)} · </bdi>
          )}
          {hostOf(preview.url)}
        </span>
        {preview.title && (
          <b>
            <bdi>{displayName(preview.title)}</bdi>
          </b>
        )}
        {preview.description && (
          <span className="link-card-desc">
            <bdi>{displayName(preview.description)}</bdi>
          </span>
        )}
      </span>
    </a>
  )
}

export function LocationCard({ location }: { location: GeoLocation }) {
  const coords = `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`
  return (
    <a className="place" href={mapUrl(location)} target="_blank" rel="noreferrer">
      <span className="place-pin" aria-hidden="true">
        <MapPin size={20} />
      </span>
      <span className="place-text">
        <b className="truncate">{location.name || 'Shared location'}</b>
        <span className="truncate">{coords}</span>
      </span>
      <span className="place-open">Open in map</span>
    </a>
  )
}
