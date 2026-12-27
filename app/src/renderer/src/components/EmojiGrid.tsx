import {
  Clock,
  Flag,
  Hand,
  Heart,
  Lightbulb,
  PawPrint,
  Plane,
  Search,
  Smile,
  Utensils,
  Volleyball,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { favouritesIn } from '@/lib/prefs'
import { isComposing } from '@/lib/keys'
import { isTouch } from '@/lib/screen'
import { useStore } from '@/store'
import {
  loadEmoji,
  recentEmoji,
  rememberEmoji,
  searchEmoji,
  setSkinTone,
  skinTone,
  withSkin,
  type EmojiData,
  type EmojiEntry,
} from '@/lib/emoji'

const COLUMNS = 8
/** By the key of the group in emojibase. */
const GROUP_ICONS: Record<string, LucideIcon> = {
  'smileys-emotion': Smile,
  'people-body': Hand,
  'animals-nature': PawPrint,
  'food-drink': Utensils,
  'travel-places': Plane,
  activities: Volleyball,
  objects: Lightbulb,
  symbols: Heart,
  flags: Flag,
}
const TONE_SWATCHES = ['#f5c518', '#f7d7b5', '#e2b98f', '#c48e63', '#8d5a36', '#4b3022']

interface Cell {
  /** Stays the same when the skin tone changes. */
  id: string
  emoji: string
  label: string
}

interface CellsProps {
  cells: Cell[]
  scroller: RefObject<HTMLDivElement | null>
  onPick: (emoji: string) => void
}

/** Rows of emoji, each drawn when it comes near the visible part. */
function EmojiCells({ cells, ...rest }: CellsProps) {
  const rows: Cell[][] = []
  for (let i = 0; i < cells.length; i += COLUMNS) rows.push(cells.slice(i, i + COLUMNS))
  return rows.map((row, i) => <EmojiRow key={i} cells={row} {...rest} />)
}

/**
 * The first time an emoji is laid out in a session takes milliseconds, so all of them at once
 * freeze the window for seconds. The buttons are always there, for the keyboard, screen readers and
 * the scroll height; only the emoji inside them wait.
 */
function EmojiRow({ cells, scroller, onPick }: CellsProps) {
  const [near, setNear] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (near || !box.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true)
      },
      { root: scroller.current, rootMargin: '70px 0px' },
    )
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [near, scroller])

  return (
    <div className="emoji-grid" ref={box}>
      {cells.map((c) => (
        <button
          type="button"
          key={c.id}
          className="emoji-cell"
          title={c.label}
          aria-label={c.label}
          onClick={() => onPick(c.emoji)}
        >
          {near && c.emoji}
        </button>
      ))}
    </div>
  )
}

interface Props {
  onPick: (emoji: string) => void
  /** A row of your usual reactions on top, for reacting to a message. */
  quick?: boolean
  /** The chat takes no other emoji than these. */
  only?: readonly string[]
}

/** The emoji picker: search, categories, recents and a skin tone. Its data loads on first use. */
export function EmojiGrid(props: Props) {
  return props.only?.length ? <FewEmoji only={props.only} {...props} /> : <AllEmoji {...props} />
}

function FewEmoji({ only, onPick }: Props & { only: readonly string[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  return (
    <div className="emoji-picker">
      <p className="emoji-note">This chat takes only these reactions.</p>
      <div className="emoji-scroll scroll" ref={scroller}>
        <EmojiCells
          cells={only.map((e) => ({ id: e, emoji: e, label: e }))}
          scroller={scroller}
          onPick={onPick}
        />
      </div>
    </div>
  )
}

function AllEmoji({ onPick, quick = false }: Props) {
  const [data, setData] = useState<EmojiData | null>(null)
  const [failed, setFailed] = useState(false)
  const usual = useStore((s) => s.prefs.quickReactions)
  const [query, setQuery] = useState('')
  const [tone, setTone] = useState(skinTone)
  const [toneOpen, setToneOpen] = useState(false)
  const [active, setActive] = useState('recent')
  const [recent] = useState(recentEmoji)
  const scroller = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    loadEmoji().then(
      (loaded) => alive && setData(loaded),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
    }
  }, [])

  // The surrounding menu focuses its first button; the search field is the better start.
  // Not with an on-screen keyboard: that would cover the emoji.
  useEffect(() => {
    if (isTouch()) return
    let tries = 0
    const timer = window.setInterval(() => {
      const field = search.current
      const at = document.activeElement
      tries += 1
      if (!field || tries > 15 || at === field || at?.closest('.emoji-scroll')) {
        if (tries > 15 || at === field || at?.closest('.emoji-scroll')) window.clearInterval(timer)
        return
      }
      field.focus({ preventScroll: true })
    }, 80)
    return () => window.clearInterval(timer)
  }, [data])

  const results = useMemo(
    () => (data && query.trim() ? searchEmoji(data, query) : null),
    [data, query],
  )

  const pick = (emoji: string): void => {
    rememberEmoji(emoji)
    onPick(emoji)
  }

  const jump = (id: string): void => {
    const box = scroller.current
    const target = box?.querySelector<HTMLElement>(`[data-section="${id}"]`)
    // Not smooth: that would draw every emoji on the way.
    if (box && target) box.scrollTo({ top: target.offsetTop })
    setActive(id)
  }

  const onScroll = (): void => {
    const box = scroller.current
    if (!box) return
    const sections = [...box.querySelectorAll<HTMLElement>('[data-section]')]
    const here = sections.findLast((s) => s.offsetTop <= box.scrollTop + 12)
    if (here?.dataset.section) setActive(here.dataset.section)
  }

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[event.key]
    if (step === undefined) return
    const cells = [...(scroller.current?.querySelectorAll<HTMLElement>('.emoji-cell') ?? [])]
    const index = cells.indexOf(document.activeElement as HTMLElement)
    if (index < 0) return
    event.preventDefault()
    event.stopPropagation()
    const next = cells[index + step]
    if (next) next.focus()
    else if (step < 0) search.current?.focus()
  }

  const chooseTone = (next: number): void => {
    setTone(next)
    setSkinTone(next)
    setToneOpen(false)
  }

  const grid = (entries: EmojiEntry[]): React.ReactNode => (
    <EmojiCells
      cells={entries.map((e) => ({ id: e.emoji, emoji: withSkin(e, tone), label: e.label }))}
      scroller={scroller}
      onPick={pick}
    />
  )

  return (
    <div className="emoji-picker">
      {quick && (
        <div className="emoji-quick">
          {favouritesIn(usual, undefined).map((e) => (
            <button type="button" key={e} aria-label={`React with ${e}`} onClick={() => pick(e)}>
              {e}
            </button>
          ))}
        </div>
      )}
      <div className="emoji-top">
        <label className="emoji-search">
          <Search size={14} aria-hidden="true" />
          <input
            ref={search}
            data-autofocus
            type="text"
            value={query}
            placeholder="Search emoji"
            aria-label="Search emoji"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e.nativeEvent)) return
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                e.stopPropagation()
                scroller.current?.querySelector<HTMLElement>('.emoji-cell')?.focus()
              } else if (e.key === 'Enter' && results?.[0]) {
                e.preventDefault()
                pick(withSkin(results[0], tone))
              }
            }}
          />
        </label>
        <button
          type="button"
          className="emoji-tone"
          aria-label="Skin tone"
          aria-expanded={toneOpen}
          title="Skin tone"
          onClick={() => setToneOpen((o) => !o)}
        >
          <span style={{ background: TONE_SWATCHES[tone] }} />
        </button>
      </div>
      {toneOpen && (
        <div className="emoji-tones" role="group" aria-label="Skin tone">
          {TONE_SWATCHES.map((color, i) => (
            <button
              type="button"
              key={color}
              aria-label={i === 0 ? 'Default' : `Tone ${i}`}
              aria-pressed={tone === i}
              onClick={() => chooseTone(i)}
            >
              <span style={{ background: color }} />
            </button>
          ))}
        </div>
      )}
      {data && !results && (
        <div className="emoji-tabs" role="group" aria-label="Categories">
          {recent.length > 0 && (
            <button
              type="button"
              aria-label="Recent"
              title="Recent"
              aria-pressed={active === 'recent'}
              onClick={() => jump('recent')}
            >
              <Clock size={16} aria-hidden="true" />
            </button>
          )}
          {data.groups.map((g) => {
            const Icon = GROUP_ICONS[g.key] ?? Smile
            return (
              <button
                type="button"
                key={g.key}
                aria-label={g.name}
                title={g.name}
                aria-pressed={active === g.key}
                onClick={() => jump(g.key)}
              >
                <Icon size={16} aria-hidden="true" />
              </button>
            )
          })}
        </div>
      )}
      <div className="emoji-scroll scroll" ref={scroller} onScroll={onScroll} onKeyDown={onGridKey}>
        {failed ? (
          <p className="emoji-note">Could not load the emoji list. Close this and try again.</p>
        ) : !data ? (
          <span className="spinner emoji-loading" role="status" aria-label="Loading emoji" />
        ) : results ? (
          results.length === 0 ? (
            <p className="emoji-note">No emoji for “{query.trim()}”.</p>
          ) : (
            grid(results)
          )
        ) : (
          <>
            {recent.length > 0 && (
              <section data-section="recent">
                <h3>Recent</h3>
                <EmojiCells
                  cells={recent.map((e) => ({ id: e, emoji: e, label: e }))}
                  scroller={scroller}
                  onPick={pick}
                />
              </section>
            )}
            {data.groups.map((g) => (
              <section key={g.key} data-section={g.key}>
                <h3>{g.name}</h3>
                {grid(g.entries)}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
