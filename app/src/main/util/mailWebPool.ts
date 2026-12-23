/** Which pages of web mailboxes stay in memory. Pure, no electron imports. */

export interface PooledPage {
  id: string
  lastUsed: number
  /** On the screen now: never goes. */
  visible: boolean
  /** Someone is writing a mail in it, or has a window of it open: goes last. */
  busy: boolean
}

/**
 * How many pages stay when Atrium may choose, for the memory of the computer: one for every 8 GB,
 * and 2 to 8. A page takes a few hundred MB.
 */
export const pagesFor = (bytes: number): number =>
  Math.max(2, Math.min(8, Math.round(bytes / 8 / 1024 ** 3)))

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
