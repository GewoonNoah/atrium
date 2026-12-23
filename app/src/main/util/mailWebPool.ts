/** Which pages of web mailboxes stay in memory. Pure, no electron imports. */

export interface PooledPage {
  id: string
  lastUsed: number
  /** On the screen now: never goes. */
  visible: boolean
  /** Someone is writing a mail in it, or has a window of it open: goes last. */
  busy: boolean
}

/** The one in front of you and the one before it. */
const LEAST = 2

/**
 * How many pages stay when Atrium may choose, for the memory of the computer: one for every 8 GB,
 * and 2 to 8. A page takes a few hundred MB.
 */
export const pagesFor = (bytes: number): number =>
  Math.max(LEAST, Math.min(8, Math.round(bytes / 8 / 1024 ** 3)))

/** What a page takes, about. */
const PAGE_BYTES = 200 * 1024 ** 2

export interface Memory {
  total: number
  /** What programs can still get, without what the system only keeps because it may. */
  free: number
}

/**
 * How many pages may stay now that `awake` of them are: fewer than `most` while the computer is short
 * of memory, because then a page that waits makes everything else slow. One more only with room for
 * two, so that a page does not come and go.
 */
export function pagesNow(most: number, awake: number, { total, free }: Memory): number {
  const spare = free - total / 10
  if (spare < 0) return Math.max(LEAST, Math.min(most, awake - Math.ceil(-spare / PAGE_BYTES)))
  return spare >= 2 * PAGE_BYTES ? most : Math.max(LEAST, Math.min(most, awake))
}

/** The pages to end so that `room` more fit in the limit, least recently used first. */
export function pagesToEnd(pages: PooledPage[], limit: number, room = 0): string[] {
  const excess = pages.length + room - limit
  if (excess <= 0) return []
  return pages
    .filter((page) => !page.visible)
    .sort((a, b) => Number(a.busy) - Number(b.busy) || a.lastUsed - b.lastUsed)
    .slice(0, excess)
    .map((page) => page.id)
}
