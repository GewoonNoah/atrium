import {
  Download,
  File as FileIcon,
  Film,
  Image as ImageIcon,
  ImageOff,
  MapPin,
  Play,
} from 'lucide-react'
import { displayName } from '@/lib/files'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Attachment, GeoLocation, LinkPreview, Message } from '@/api/types'
import { getClient } from '@/api/session'
import { mapUrl } from '@/lib/location'
import { formatFileSize } from '@/lib/time'
import { useStore } from '@/store'
import { browse, isVisual, stageOf } from '../viewer/kind'
import { formatDuration } from './format'
import { LARGE, whyNotHere } from './missing'
import { saveAttachments, srcOf } from './save'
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

/** Opens the viewer, with everything of the same kind in the chat to browse. */
export function openInViewer(message: Message, attachment: Attachment): void {
  const { messages, setLightbox } = useStore.getState()
  setLightbox(browse(messages[message.chat_id] ?? [message], message, attachment))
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
        <span className="media-broken">
          <span className="spinner" aria-hidden="true" />
        </span>
      ) : video ? (
        <video
          src={`${src}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          onError={() => setBroken(true)}
        />
      ) : (
        <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBroken(true)} />
      )}
      {video && !broken && (
        <span className="media-play">
          <Play size={16} fill="currentColor" aria-hidden="true" />
          {a.duration_ms ? <span>{formatDuration(a.duration_ms)}</span> : null}
        </span>
      )}
      {a.mime === 'image/gif' && !broken && <span className="media-tag">GIF</span>}
      {extra ? <span className="media-more">+{extra}</span> : null}
    </button>
  )
}

interface Shot {
  attachment: Attachment
  message: Message
}

function Grid({ items }: { items: Shot[] }) {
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
    <div className={`media-grid n${shown.length}`}>
      {shown.map(({ attachment: a, message }, i) => (
        <div key={`${message.id}:${i}`} className="cell" data-of={message.id}>
          {a.state ? (
            <NotDownloaded attachment={a} message={message} />
          ) : (
            <Tile
              attachment={a}
              message={message}
              width={cellWidth(a, shown.length === 2 || shown.length === 4 ? MAX_W / 2 : 280)}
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

function FileCard({ attachment: a, message }: { attachment: Attachment; message: Message }) {
  const ext = (a.name.split('.').pop() ?? '').slice(0, 4).toUpperCase()
  const name = displayName(a.name) || 'File'
  const reader = stageOf(a) !== 'other'
  const save = (): void => void saveAttachments([a])
  const read = (): void => openInViewer(message, a)
  return (
    <div className="file-row">
      <button
        type="button"
        className="file"
        aria-label={reader ? `Open ${name}` : `Save ${name}`}
        onClick={reader ? read : save}
      >
        <span className="file-icon" aria-hidden="true">
          <FileIcon size={20} />
          {ext && ext !== a.name.toUpperCase() && <i>{ext}</i>}
        </span>
        <span className="file-text">
          <span className="truncate">
            <bdi>{name}</bdi>
          </span>
          {a.size !== undefined && <span>{formatFileSize(a.size)}</span>}
        </span>
        {!reader && <Download size={16} aria-hidden="true" />}
      </button>
      {reader && (
        <button
          type="button"
          className="icon-btn"
          aria-label={`Save ${name}`}
          title="Save"
          onClick={save}
        >
          <Download size={16} />
        </button>
      )}
    </div>
  )
}

const KIND_NAMES: Partial<Record<Attachment['kind'], string>> = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
}

/** A received file that is not here, with what to do about it. */
function NotDownloaded({ attachment: a, message }: { attachment: Attachment; message: Message }) {
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const named = a.kind === 'file' || a.kind === 'audio'
  const label = (named && displayName(a.name)) || KIND_NAMES[a.kind] || 'File'
  const size = a.size ? formatFileSize(a.size) : ''
  const why = whyNotHere(a, message.network)
  const coming = a.state === 'queued'
  const fetchIt = (): void => {
    if (!a.retry_ref) return
    setAsking(true)
    setError('')
    getClient()
      .retryMedia(message.id, a.retry_ref)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not download it'))
      .finally(() => setAsking(false))
  }
  // An old photo or sticker comes when someone looks at it, which is longer than scrolling past.
  const place = useRef<HTMLDivElement>(null)
  // So does one the phone must be asked for: what it is only turns out then.
  const unknown = !!a.retry_ref?.startsWith('ask-')
  const small = (isVisual(a) || a.kind === 'sticker' || unknown) && !(a.size && a.size > LARGE)
  const waits = small && a.state === 'on_demand' && !error
  const latest = useRef(fetchIt)
  useEffect(() => {
    latest.current = fetchIt
  })
  useEffect(() => {
    const el = place.current
    if (!waits || !el) return
    let timer = 0
    const watcher = new IntersectionObserver(([entry]) => {
      window.clearTimeout(timer)
      if (entry?.isIntersecting) timer = window.setTimeout(() => latest.current(), 500)
    })
    watcher.observe(el)
    return () => {
      window.clearTimeout(timer)
      watcher.disconnect()
    }
  }, [waits])
  // Keep the place of what comes in a moment, so the chat does not jump.
  if (waits || (coming && small)) {
    return (
      <div
        ref={place}
        className="tile-coming"
        style={a.kind === 'sticker' ? { width: 140, height: 140 } : singleSize(a)}
        role="status"
        aria-label="Downloading…"
      >
        <span className="spinner" aria-hidden="true" />
      </div>
    )
  }
  const Icon = a.kind === 'video' ? Film : a.kind === 'image' ? ImageIcon : FileIcon
  return (
    <div
      className="file file-missing"
      data-state={a.state}
      role="group"
      aria-label={label}
      aria-busy={coming}
    >
      <span className="file-icon" aria-hidden="true">
        {coming ? <span className="spinner" /> : <Icon size={20} />}
      </span>
      <span className="file-text">
        <span className="truncate">
          <bdi>{label}</bdi>
        </span>
        <span>{[size, why].filter(Boolean).join(' · ')}</span>
        {error && <span role="alert">{error}</span>}
      </span>
      {!coming && a.retry_ref && (
        <button type="button" className="btn" disabled={asking} onClick={fetchIt}>
          {a.state === 'on_demand' ? 'Download' : 'Try again'}
        </button>
      )}
    </div>
  )
}

/** Everything attached to a message, in the order people expect: stickers, media, audio, files. */
export function AttachmentList({ message, open }: { message: Message; open: boolean }) {
  const missing = message.attachments.filter((a) => a.state)
  const list = message.attachments.filter((a) => !a.state)
  const stickers = list.filter((a) => a.kind === 'sticker')
  const visual = list.filter(isVisual)
  const audio = list.filter((a) => a.kind === 'audio')
  const files = list.filter((a) => a.kind === 'file')
  return (
    <>
      {missing.map((a, i) => (
        <NotDownloaded key={a.retry_ref ?? `missing-${i}`} attachment={a} message={message} />
      ))}
      {stickers.map((a) => (
        <img
          key={a.id}
          className="sticker"
          data-attachment={a.id}
          src={srcOf(a, 200)}
          alt={displayName(a.name) || 'Sticker'}
          loading="lazy"
          draggable={false}
        />
      ))}
      {visual.length > 0 && <Grid items={visual.map((attachment) => ({ attachment, message }))} />}
      {audio.map((a) => (
        <div key={a.id} className="bubble audio-bubble">
          <VoicePlayer
            src={srcOf(a)}
            message={a.url.startsWith('blob:') ? undefined : message}
            attachment={a}
            open={open}
            waveform={a.waveform}
            durationMs={a.duration_ms}
            voice={a.voice}
            label={a.voice ? 'Voice message' : displayName(a.name) || 'Audio'}
          />
        </div>
      ))}
      {files.map((a) => (
        <FileCard key={a.id} attachment={a} message={message} />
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

export function LinkCard({ preview }: { preview: LinkPreview }) {
  const [noImage, setNoImage] = useState(false)
  const href = webUrl(preview.url)
  if (!href || (!preview.title && !preview.description && !preview.image_url)) return null
  return (
    <a className="link-card" href={href} target="_blank" rel="noreferrer">
      {preview.image_url && !noImage && (
        <img
          src={getClient().mediaUrl(preview.image_url, 360)}
          alt=""
          loading="lazy"
          draggable={false}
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
