import { Tick } from '@/components/Tick'
import { useEffect, useMemo, useState } from 'react'
import { bridgeError } from '@/lib/ai'
import type { Attachment, Chat, Message } from '@/api/types'
import type { Gif } from '@shared/ipc'
import { EmojiGrid } from '@/components/EmojiGrid'
import { useStore } from '@/store'
import { useCloudKeys } from '@/lib/cloudKeys'
import { columnsOf, findGifs, noteGif, previewOf } from '@/lib/gifs'
import { downloadGif } from '@/lib/helper'
import { keepPicture } from '@/lib/keptPictures'
import { isWebVersion } from '@/lib/web'
import { useSecretAnswer } from './hooks'
import { srcOf } from './save'
import { StickerPacks } from './StickerPacks'
import { STICKER_PACK, stickerSrc, type PackSticker } from './stickerPack'

type Tab = 'emoji' | 'gif' | 'sticker'

interface Props {
  chat: Chat
  onEmoji: (emoji: string) => void
  onGif: SendGif
  onSticker: (sticker: Attachment) => void
  onPackSticker: (sticker: PackSticker) => void
}

/** Emoji, GIFs and stickers in one panel; a tab only shows when the network can send it. */
export function PickerPanel({ chat, onEmoji, onGif, onSticker, onPackSticker }: Props) {
  const [tab, setTab] = useState<Tab>('emoji')
  const tabs: { id: Tab; label: string }[] = [{ id: 'emoji', label: 'Emoji' }]
  if (chat.capabilities.attachments) tabs.push({ id: 'gif', label: 'GIF' })
  // A network without stickers gets them as a picture.
  if (chat.capabilities.attachments) tabs.push({ id: 'sticker', label: 'Stickers' })
  return (
    <div className="picker">
      {tabs.length > 1 && (
        <div className="picker-tabs" role="tablist" aria-label="Picker">
          {tabs.map((t) => (
            <button
              type="button"
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      {tab === 'emoji' && <EmojiGrid onPick={onEmoji} />}
      {tab === 'gif' && <GifTab video={!!chat.capabilities.gif_video} onPick={onGif} />}
      {tab === 'sticker' && (
        <StickerTab accountId={chat.account_id} onPick={onSticker} onPack={onPackSticker} />
      )}
    </div>
  )
}

function sniff(bytes: Uint8Array): string {
  const head = String.fromCharCode(...bytes.slice(0, 12))
  if (head.startsWith('GIF8')) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  if (head.slice(4, 8) === 'ftyp') return 'video/mp4'
  if (bytes[0] === 0x89 && head.slice(1, 4) === 'PNG') return 'image/png'
  return 'image/gif'
}

export type SendGif = (file: File, size: { width: number; height: number }) => void

/**
 * Fetches the GIF itself, and gives it as a file. Busy has the id until then.
 * With `video` the network shows a video that loops as a GIF.
 */
export function useGifSender(video: boolean, onPick: SendGif) {
  const [busy, setBusy] = useState<string | null>(null)
  const choose = async (gif: Gif): Promise<void> => {
    setBusy(gif.id)
    try {
      const data = await (await downloadGif(gif.id, video)).arrayBuffer()
      if (data.byteLength === 0) throw new Error('empty')
      const mime = sniff(new Uint8Array(data))
      const ext = mime.split('/')[1] ?? 'gif'
      void noteGif(gif)
      onPick(
        new File([data], `${gif.title || 'gif'}.${ext}`.replace(/[\\/:*?"<>|]/g, ''), {
          type: mime,
        }),
        {
          width: gif.width,
          height: gif.height,
        },
      )
    } catch {
      setBusy(null)
      useStore
        .getState()
        .showToast('Could not download that GIF. Try another one.', { tone: 'error' })
    }
  }
  return { busy, choose }
}

/** The preview of a GIF. Its place is there at once; without a preview it has the name. */
export function GifPicture({ gif }: { gif: Gif }) {
  const [src, setSrc] = useState<string | null>(gif.preview || null)
  useEffect(() => {
    let live = true
    previewOf(gif, () => live).then(
      (preview) => live && setSrc(preview),
      () => live && setSrc(''),
    )
    return () => {
      live = false
    }
  }, [gif])
  const style = { aspectRatio: `${gif.width} / ${gif.height}` }
  if (src) return <img src={src} alt="" draggable={false} style={style} />
  return (
    <span className="gif-blank" style={style}>
      {src === '' && (gif.title || 'GIF')}
    </span>
  )
}

/** GIPHY wants a key: that of the cloud, or in a browser of the computer that has it. */
export function NoGifKey() {
  const cloud = useCloudKeys((s) => s.where === 'cloud')
  return (
    <div className="picker-empty">
      {isWebVersion && !cloud ? (
        <p>
          Your computer searches the GIFs. That needs Atrium open on it, and a free key from GIPHY
          in its settings, under Writing and labels.
        </p>
      ) : (
        <>
          <p>GIF search needs a free key from GIPHY.</p>
          <button
            type="button"
            className="btn"
            onClick={() => useStore.getState().openSettings('writing', 'giphy-key')}
          >
            Add a key in settings
          </button>
        </>
      )}
    </div>
  )
}

function GifTab({ video, onPick }: { video: boolean; onPick: SendGif }) {
  const hasKey = useSecretAnswer('giphy')
  const [query, setQuery] = useState('')
  const [gifs, setGifs] = useState<Gif[] | null>(null)
  const [error, setError] = useState('')
  const { busy, choose } = useGifSender(video, onPick)

  useEffect(() => {
    if (hasKey === false) return
    let alive = true
    const timer = setTimeout(
      () => {
        setError('')
        findGifs(query.trim(), !query.trim()).then(
          (list) => {
            if (!alive) return
            // In the order of the list, so the top fills first. The tiles would ask by column.
            for (const gif of list) previewOf(gif, () => alive).catch(() => undefined)
            setGifs(list)
          },
          (e: unknown) => {
            if (!alive) return
            setGifs([])
            setError(bridgeError(e, 'Could not load GIFs.'))
          },
        )
      },
      query ? 300 : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [hasKey, query])

  const columns = useMemo(() => columnsOf(gifs ?? [], 2), [gifs])

  if (hasKey === false) return <NoGifKey />

  return (
    <div className="gif-tab">
      <input
        className="input"
        type="search"
        value={query}
        placeholder="Search GIPHY"
        aria-label="Search GIFs"
        data-autofocus
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="gif-grid scroll">
        {gifs === null || (error && hasKey === null) ? (
          <span className="spinner emoji-loading" role="status" aria-label="Loading GIFs" />
        ) : gifs.length === 0 ? (
          <p className="emoji-note">{error || (query ? 'No GIFs found.' : 'No GIFs to show.')}</p>
        ) : (
          columns.map((column, i) => (
            <div key={i}>
              {column.map((g) => (
                <button
                  type="button"
                  key={g.id}
                  disabled={busy !== null}
                  aria-label={g.title || 'GIF'}
                  style={{ aspectRatio: `${g.width} / ${g.height}` }}
                  onClick={() => void choose(g)}
                >
                  <GifPicture gif={g} />
                  {busy === g.id && <span className="spinner" />}
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** The stickers in these messages, the last one first. */
export function receivedStickers(messages: Record<string, Message[]>): Attachment[] {
  const seen = new Map<string, Attachment & { at: number }>()
  for (const list of Object.values(messages)) {
    for (const m of list) {
      if (m.deleted) continue
      for (const a of m.attachments) {
        if (a.kind !== 'sticker' || a.state || a.url.startsWith('blob:')) continue
        const known = seen.get(a.id)
        if (!known || known.at < m.timestamp) seen.set(a.id, { ...a, at: m.timestamp })
      }
    }
  }
  return [...seen.values()].sort((a, b) => b.at - a.at)
}

export function StickerTab({
  accountId,
  query = '',
  onPick,
  onPack,
}: {
  /** Whose sticker packs come with it. */
  accountId: string
  /** Only stickers with this in their name. */
  query?: string
  onPick: (sticker: Attachment) => void
  onPack: (sticker: PackSticker) => void
}) {
  const messages = useStore((s) => s.messages)
  const received = useMemo(
    () =>
      receivedStickers(messages)
        .filter((a) => (a.name ?? '').toLowerCase().includes(query.toLowerCase()))
        .slice(0, 60),
    [messages, query],
  )
  const pack = STICKER_PACK.filter((s) => s.label.toLowerCase().includes(query.toLowerCase()))

  if (query && received.length + pack.length === 0)
    return <p className="gif-wall-note">No stickers found.</p>

  return (
    <div className="sticker-tab scroll">
      {received.length > 0 && (
        <section aria-label="Received">
          <h3 className="sticker-head">Received</h3>
          <div className="sticker-grid">
            {received.map((s) => (
              <button
                type="button"
                key={s.id}
                aria-label={s.name || 'Sticker'}
                onClick={() => onPick(s)}
              >
                <img
                  src={srcOf(s)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                  onLoad={() => keepPicture(srcOf(s))}
                />
                <Tick />
              </button>
            ))}
          </div>
        </section>
      )}
      {!query && <StickerPacks accountId={accountId} onPick={onPick} />}
      {pack.length > 0 && (
        <section aria-label="Atrium stickers">
          <h3 className="sticker-head">Atrium</h3>
          <div className="sticker-grid">
            {pack.map((s) => (
              <button
                type="button"
                key={s.id}
                aria-label={s.label}
                title={s.label}
                onClick={() => onPack(s)}
              >
                <img src={stickerSrc(s)} alt="" draggable={false} />
                <Tick />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
