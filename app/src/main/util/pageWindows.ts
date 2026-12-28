import type { PagePlace } from '../../shared/ipc'
import { parseBounds, type SavedBounds } from './bounds'

/** A window with a page of its own beside the main window, as it is kept for the next start. */
export interface SavedPage {
  place: PagePlace
  bounds?: SavedBounds
}

export const MAX_PAGE_WINDOWS = 8

/** What a page asks to open. The page itself knows which views there are. */
export function parsePlace(raw: unknown): PagePlace | null {
  const { view, key } = (raw ?? {}) as Record<string, unknown>
  if (typeof view !== 'string' || !/^[a-z-]{1,30}$/.test(view)) return null
  return typeof key === 'string' && key && key.length <= 500 ? { view, key } : { view }
}

/** The same names as in renderer/src/lib/page.ts. */
export function pageQuery(id: string, place: PagePlace): string {
  const query = new URLSearchParams({ beside: id, page: place.view })
  if (place.key) query.set('open', place.key)
  return query.toString()
}

/** The page keeps its address in step with what it shows. */
export function placeOf(url: string): PagePlace | null {
  if (!URL.canParse(url)) return null
  const { searchParams: query } = new URL(url)
  return parsePlace({ view: query.get('page'), key: query.get('open') })
}

export function parsePages(raw: unknown): SavedPage[] {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_PAGE_WINDOWS).flatMap((entry: unknown) => {
    const { place: at, bounds } = (entry ?? {}) as Record<string, unknown>
    const place = parsePlace(at)
    return place ? [{ place, bounds: parseBounds(bounds) ?? undefined }] : []
  })
}
