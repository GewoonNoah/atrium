import { Tick } from '@/components/Tick'
import {
  ArrowLeft,
  Clock9,
  Frown,
  Heart,
  PartyPopper,
  Search,
  Smile,
  Star,
  Sticker,
  ThumbsUp,
  TrendingUp,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { Attachment } from '@/api/types'
import { bridgeError } from '@/lib/ai'
import {
  columnsOf,
  findGifs,
  isFavourite,
  previewOf,
  shelfOf,
  toggleFavourite,
  type Shelf,
} from '@/lib/gifs'
import { keepPicture } from '@/lib/keptPictures'
import { useStore } from '@/store'
import type { Gif } from '@shared/ipc'
import { useSecretAnswer } from './hooks'
import { KeyboardPanel } from './KeyboardPanel'
import {
  GifPicture,
  NoGifKey,
  receivedStickers,
  StickerTab,
  useGifSender,
  type SendGif,
} from './PickerPanel'
import { srcOf } from './save'
import type { PackSticker } from './stickerPack'

type Group = { id: string; label: string; icon: LucideIcon } & (
  { shelf: Shelf } | { query: string }
)

const TRENDING: Group = { id: 'trending', label: 'Trending', icon: TrendingUp, query: '' }
/** GIPHY has no groups for these, so each is a search. */
const GROUPS: Group[] = [
  { id: 'recent', label: 'Recent', icon: Clock9, shelf: 'recent' },
  { id: 'favourites', label: 'Favourites', icon: Star, shelf: 'favourites' },
  TRENDING,
  { id: 'happy', label: 'Happy', icon: Smile, query: 'happy' },
  { id: 'love', label: 'Love', icon: Heart, query: 'love' },
  { id: 'sad', label: 'Sad', icon: Frown, query: 'sad' },
  { id: 'agree', label: 'Thumbs up', icon: ThumbsUp, query: 'thumbs up' },
  { id: 'party', label: 'Party', icon: PartyPopper, query: 'party' },
]

const SEARCH_MS = 350
const COLUMNS = 3
/** The stickers you see first are fetched while you look at the GIFs, but the GIFs go first. */
const STICKERS_AHEAD = 12
const STICKERS_AFTER_MS = 1500
/** What you had open last, for the next time. */
let lastTab: 'gif' | 'sticker' = 'gif'

/** GIFs and stickers on a phone, in the place of the keyboard. Searching takes the whole screen. */
export function GifPanel(props: {
  accountId: string
  /** The network shows a video that loops as a GIF. */
  video: boolean
  onGif: SendGif
  onSticker: (sticker: Attachment) => void
  onPackSticker: (sticker: PackSticker) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState(lastTab)
  const [group, setGroup] = useState(TRENDING)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const gifs = tab === 'gif'

  useEffect(() => {
    const timer = setTimeout(() => {
      const { messages } = useStore.getState()
      for (const s of receivedStickers(messages).slice(0, STICKERS_AHEAD)) keepPicture(srcOf(s))
    }, STICKERS_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])

  const pickTab = (next: typeof tab): void => {
    lastTab = next
    setTab(next)
  }
  const stopSearching = (): void => {
    setSearching(false)
    setQuery('')
  }
  const text = query.trim()

  return (
    <KeyboardPanel label="GIFs and stickers" full={searching} grows onClose={props.onClose}>
      {searching ? (
        <div className="gif-head searching">
          <button
            type="button"
            className="icon-btn"
            aria-label="Stop searching"
            onClick={stopSearching}
          >
            <ArrowLeft size={20} />
          </button>
          <input
            ref={field}
            className="input"
            type="text"
            inputMode="search"
            enterKeyHint="search"
            value={query}
            placeholder={gifs ? 'Search GIPHY' : 'Search stickers'}
            aria-label={gifs ? 'Search GIFs' : 'Search stickers'}
            onChange={(e) => setQuery(e.target.value)}
            // The results are there already: Search only takes the keyboard away.
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          {query && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Clear search"
              onClick={() => {
                setQuery('')
                field.current?.focus()
              }}
            >
              <X size={18} />
            </button>
          )}
        </div>
      ) : (
        <div className="gif-head">
          <button
            type="button"
            className="icon-btn"
            aria-label={gifs ? 'Search GIFs' : 'Search stickers'}
            onClick={() => {
              // Within the tap, or iOS does not bring the keyboard.
              flushSync(() => setSearching(true))
              field.current?.focus()
            }}
          >
            <Search size={22} />
          </button>
          <div className="gif-switch" role="tablist" aria-label="Picker">
            <button
              type="button"
              role="tab"
              aria-selected={gifs}
              aria-label="GIFs"
              onClick={() => pickTab('gif')}
            >
              <span className="gif-mark" aria-hidden="true">
                GIF
              </span>
              <Tick />
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!gifs}
              aria-label="Stickers"
              onClick={() => pickTab('sticker')}
            >
              <Sticker size={22} />
              <Tick />
            </button>
          </div>
        </div>
      )}
      {gifs ? (
        <Gifs
          video={props.video}
          group={text ? { ...TRENDING, query: text } : group}
          onPick={props.onGif}
        />
      ) : (
        <StickerTab
          accountId={props.accountId}
          query={text}
          onPick={props.onSticker}
          onPack={props.onPackSticker}
        />
      )}
      {gifs && !searching && (
        <div className="gif-groups" role="group" aria-label="GIFs">
          {GROUPS.map((g) => (
            <button
              type="button"
              key={g.id}
              aria-label={g.label}
              aria-pressed={g.id === group.id}
              onClick={() => setGroup(g)}
            >
              <g.icon size={22} strokeWidth={1.8} />
              <Tick />
            </button>
          ))}
        </div>
      )}
    </KeyboardPanel>
  )
}

function Gifs({ video, group, onPick }: { video: boolean; group: Group; onPick: SendGif }) {
  const hasKey = useSecretAnswer('giphy')
  const { busy, choose } = useGifSender(video, onPick)
  const shelf = 'shelf' in group ? group.shelf : null
  const query = 'query' in group ? group.query : ''
  const wanted = shelf ?? `?${query}`
  const typed = !shelf && !GROUPS.some((g) => 'query' in g && g.query === query)
  const [found, setFound] = useState<{ for: string; gifs: Gif[]; error?: string } | null>(null)
  /** Goes up when you keep a GIF or no longer. */
  const [changed, setChanged] = useState(0)

  useEffect(() => {
    // Asked before it is known whether there is a key: that is a question of its own.
    if (hasKey === false) return
    let alive = true
    const timer = setTimeout(
      () => {
        ;(shelf ? shelfOf(shelf) : findGifs(query, !typed)).then(
          (gifs) => {
            if (!alive) return
            // In the order of the list, so the top fills first. The tiles would ask by column.
            for (const gif of gifs) previewOf(gif, () => alive).catch(() => undefined)
            setFound({ for: wanted, gifs })
          },
          (e: unknown) =>
            alive &&
            setFound({ for: wanted, gifs: [], error: bridgeError(e, 'Could not load GIFs.') }),
        )
      },
      typed ? SEARCH_MS : 0,
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [hasKey, shelf, query, wanted, typed, changed])

  const gifs = found?.for === wanted ? found.gifs : null
  const columns = useMemo(() => columnsOf(gifs ?? [], COLUMNS), [gifs])

  if (hasKey === false) return <NoGifKey />
  if (!gifs || (found?.error && hasKey === null))
    return (
      <div className="gif-wall-note">
        <span className="spinner" role="status" aria-label="Loading GIFs" />
      </div>
    )
  if (gifs.length === 0)
    return (
      <p className="gif-wall-note">
        {found?.error ??
          (shelf === 'recent'
            ? 'GIFs that you send show here.'
            : shelf === 'favourites'
              ? 'Hold your finger on a GIF to keep it here.'
              : 'No GIFs found.')}
      </p>
    )

  const keep = (gif: Gif): void => {
    const kept = toggleFavourite(gif)
    if (shelf === 'favourites') setChanged((n) => n + 1)
    useStore
      .getState()
      .showToast(kept ? 'Added to your favourite GIFs' : 'Removed from your favourite GIFs', {
        tone: 'done',
      })
  }

  return (
    <div className="gif-wall scroll" key={wanted}>
      {columns.map((column, i) => (
        <div key={i}>
          {column.map((g) => (
            <button
              type="button"
              className="gif-tile"
              key={g.id}
              disabled={busy !== null}
              aria-label={g.title || 'GIF'}
              aria-description={isFavourite(g.id) ? 'Favourite' : undefined}
              style={{ aspectRatio: `${g.width} / ${g.height}` }}
              onClick={() => void choose(g)}
              onContextMenu={(e) => {
                e.preventDefault()
                keep(g)
              }}
            >
              <GifPicture gif={g} />
              {busy === g.id && <span className="spinner" />}
              <Tick />
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
