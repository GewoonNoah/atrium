import { useEffect, useMemo, useState } from 'react'
import { bridgeError } from '@/lib/ai'
import type { Attachment, Chat } from '@/api/types'
import type { Gif } from '@shared/ipc'
import { EmojiGrid } from '@/components/EmojiGrid'
import { useStore } from '@/store'
import { downloadGif, searchGifs } from '@/lib/helper'
import { isWebVersion } from '@/lib/web'
import { useSecret } from './hooks'
import { srcOf } from './save'
import { STICKER_PACK, stickerSrc, type PackSticker } from './stickerPack'

type Tab = 'emoji' | 'gif' | 'sticker'

interface Props {
  chat: Chat
  onEmoji: (emoji: string) => void
  onGif: (file: File, size: { width: number; height: number }) => void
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
      {tab === 'gif' && <GifTab onPick={onGif} />}
      {tab === 'sticker' && <StickerTab onPick={onSticker} onPack={onPackSticker} />}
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

function GifTab({
  onPick,
}: {
  onPick: (file: File, size: { width: number; height: number }) => void
}) {
  const hasKey = useSecret('giphy')
  const [query, setQuery] = useState('')
  const [gifs, setGifs] = useState<Gif[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!hasKey) return
    let alive = true
    const timer = setTimeout(
      () => {
        setError('')
        searchGifs(query.trim()).then(
          (list) => alive && setGifs(list),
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

  if (!hasKey && isWebVersion)
    return (
      <div className="picker-empty">
        <p>
          Your computer searches the GIFs. That needs Atrium open on it, and a free key from GIPHY
          in its settings, under Writing and labels.
        </p>
      </div>
    )
  if (!hasKey) {
    return (
      <div className="picker-empty">
        <p>GIF search needs a free key from GIPHY.</p>
        <button
          type="button"
          className="btn"
          onClick={() => useStore.getState().openSettings('writing')}
        >
          Add a key in settings
        </button>
      </div>
    )
  }

  const choose = async (gif: Gif): Promise<void> => {
    setBusy(gif.id)
    try {
      const data = await (await downloadGif(gif.id)).arrayBuffer()
      if (data.byteLength === 0) throw new Error('empty')
      const mime = sniff(new Uint8Array(data))
      const ext = mime.split('/')[1] ?? 'gif'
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
        {gifs === null ? (
          <span className="spinner emoji-loading" role="status" aria-label="Loading GIFs" />
        ) : gifs.length === 0 ? (
          <p className="emoji-note">{error || (query ? 'No GIFs found.' : 'No GIFs to show.')}</p>
        ) : (
          gifs.map((g) => (
            <button
              type="button"
              key={g.id}
              disabled={busy !== null}
              aria-label={g.title || 'GIF'}
              onClick={() => void choose(g)}
            >
              <img
                src={g.preview}
                alt=""
                loading="lazy"
                style={{ aspectRatio: `${g.width} / ${g.height}` }}
              />
              {busy === g.id && <span className="spinner" />}
            </button>
          ))
        )}
      </div>
    </div>
  )
}

function StickerTab({
  onPick,
  onPack,
}: {
  onPick: (sticker: Attachment) => void
  onPack: (sticker: PackSticker) => void
}) {
  const messages = useStore((s) => s.messages)
  const received = useMemo(() => {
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
    return [...seen.values()].sort((a, b) => b.at - a.at).slice(0, 60)
  }, [messages])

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
                <img src={srcOf(s)} alt="" loading="lazy" draggable={false} />
              </button>
            ))}
          </div>
        </section>
      )}
      <section aria-label="Atrium stickers">
        <h3 className="sticker-head">Atrium</h3>
        <div className="sticker-grid">
          {STICKER_PACK.map((s) => (
            <button
              type="button"
              key={s.id}
              aria-label={s.name}
              title={s.name}
              onClick={() => onPack(s)}
            >
              <img src={stickerSrc(s)} alt="" draggable={false} />
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}
