import { create } from 'zustand'

/** What is folded in and hidden around the calendar. It is about this screen, so it does not sync. */
const KEY = 'atrium.calendar.panels'
/** Requests are at most three months old, so older ones can go. */
const MOST_HIDDEN = 200

interface Kept {
  /** The small month and the calendars stand beside the calendar, where there is room. */
  side: boolean
  /** The folded groups of calendars, each by the id of its first calendar. */
  folded: readonly string[]
  /** The mails of requests that somebody took out of the list without an answer. */
  hidden: readonly string[]
}

interface PanelState extends Kept {
  setSide(side: boolean): void
  fold(id: string, folded: boolean): void
  hide(id: string, hidden: boolean): void
}

const texts = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

function load(): Kept {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Record<string, unknown>>
    return { side: raw.side !== false, folded: texts(raw.folded), hidden: texts(raw.hidden) }
  } catch {
    return { side: true, folded: [], hidden: [] }
  }
}

const put = (list: readonly string[], id: string, there: boolean): string[] => {
  const rest = list.filter((x) => x !== id)
  return there ? [...rest, id] : rest
}

export const usePanels = create<PanelState>()((set, get) => {
  const keep = (change: Partial<Kept>): void => {
    set(change)
    const { side, folded, hidden } = get()
    try {
      localStorage.setItem(KEY, JSON.stringify({ side, folded, hidden }))
    } catch {
      // Storage may be unavailable; it then lasts for this session only.
    }
  }
  return {
    ...load(),
    setSide: (side) => keep({ side }),
    fold: (id, folded) => keep({ folded: put(get().folded, id, folded) }),
    hide: (id, hidden) => keep({ hidden: put(get().hidden, id, hidden).slice(-MOST_HIDDEN) }),
  }
})
