import { useEffect, useRef } from 'react'
import { getClient } from '@/api/session'
import type { Attachment } from '@/api/types'
import type { MediaItem } from '@/store/types'
import { LARGE } from '../thread-parts/missing'
import { srcOf } from '../thread-parts/save'
import { stageOf } from './kind'

/** How long one stays on a file before it is fetched: not for one that is passed on the way. */
export const DWELL = 250

/** The next two and the previous one. The core takes the last asked first, so the next one is last. */
const AHEAD = [2, -1, 1]

/** A file that is small enough to be fetched without a click. */
export const isSmall = (a: Attachment): boolean => (a.size ?? 0) <= LARGE

/** The photo on the screen is still on its way, so nothing else may get in front of it. */
export const stillComing = (a: Attachment): boolean =>
  a.state === 'queued' || (a.state === 'on_demand' && isSmall(a))

/** The photos around `at` that are worth fetching, and were not asked for before. */
export function wantedAhead(
  items: MediaItem[],
  at: number,
  asked: ReadonlySet<string>,
): { id: string; ref: string }[] {
  return AHEAD.flatMap((offset) => {
    const item = items[at + offset]
    const a = item?.attachment
    if (!a || a.kind !== 'image' || a.state !== 'on_demand' || !isSmall(a)) return []
    if (!a.retry_ref || asked.has(a.retry_ref)) return []
    return [{ id: item.message.id, ref: a.retry_ref }]
  })
}

/** Fetches the photos around the one on the screen, and decodes those that are here. */
export function useAhead(items: MediaItem[], at: number): void {
  const asked = useRef(new Set<string>())
  const current = items[at]?.attachment
  const hold = !current || stillComing(current)
  useEffect(() => {
    if (hold) return
    const timer = setTimeout(() => {
      for (const { id, ref } of wantedAhead(items, at, asked.current)) {
        asked.current.add(ref)
        // Nobody waits for it yet; the viewer says what is wrong when one gets there.
        getClient()
          .retryMedia(id, ref)
          .catch(() => undefined)
      }
    }, DWELL)
    return () => clearTimeout(timer)
  }, [items, at, hold])

  const here = [1, -1, 2]
    .map((offset) => items[at + offset]?.attachment)
    .filter((a) => a !== undefined && stageOf(a) === 'image')
    .map((a) => srcOf(a!))
    .join('\n')
  useEffect(() => {
    for (const src of here.split('\n').filter(Boolean)) {
      const img = new Image()
      img.src = src
      img.decode().catch(() => undefined)
    }
  }, [here])
}
