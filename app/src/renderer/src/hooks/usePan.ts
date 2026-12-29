import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'

/** A finger that goes this far to the side moves the page, and no longer presses what is below it. */
const SLOP = 8
/** Faster than this, in px per ms, goes on, however short it was. */
const FLICK = 0.35
const SETTLE_MS = 260

/**
 * Lets a finger pull days to the side, as in the calendar of a phone. The styles move what is in the
 * element by `--pan`; the days before and after stand ready beside it. `stops` is in how many parts
 * the width can stop, and `onGo` hears how many of those it went on. Up and down stays scrolling,
 * for which the element needs `touch-action: pan-y`.
 */
export function usePan(
  ref: RefObject<HTMLElement | null>,
  { on, stops, onGo }: { on: boolean; stops: number; onGo: (by: number) => void },
): void {
  const go = useRef(onGo)
  useEffect(() => {
    go.current = onGo
  })
  useEffect(() => {
    const el = ref.current
    if (!on || !el) return
    let from: { id: number; x: number; y: number; at: number } | null = null
    let moving = false
    /** Ends the way to the next days at once, for a finger that is there again already. */
    let finish: (() => void) | null = null

    const down = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return
      finish?.()
      from = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp }
      moving = false
    }
    const move = (e: PointerEvent): void => {
      if (!from || e.pointerId !== from.id) return
      const dx = e.clientX - from.x
      if (!moving) {
        if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(e.clientY - from.y)) return
        moving = true
        el.setPointerCapture(e.pointerId)
      }
      el.style.setProperty('--pan', `${dx}px`)
    }
    const settle = (by: number, width: number): void => {
      const end = (): void => {
        clearTimeout(timer)
        finish = null
        // The new days have to be there in the same frame in which they are back in the middle.
        if (by !== 0) flushSync(() => go.current(by))
        el.classList.remove('settling')
        el.style.removeProperty('--pan')
      }
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const timer = setTimeout(end, calm ? 0 : SETTLE_MS)
      finish = end
      el.classList.add('settling')
      el.style.setProperty('--pan', `${-by * width}px`)
    }
    const up = (e: PointerEvent): void => {
      if (!from || e.pointerId !== from.id) return
      const dx = e.clientX - from.x
      const speed = Math.abs(dx) / Math.max(1, e.timeStamp - from.at)
      from = null
      if (!moving) return
      const width = (el.querySelector('.cal-pages')?.clientWidth ?? el.clientWidth) / stops
      const near = Math.round(-dx / width)
      const by = near === 0 && speed > FLICK ? -Math.sign(dx) : near
      settle(e.type === 'pointercancel' ? 0 : Math.max(-stops, Math.min(stops, by)), width)
    }
    el.addEventListener('pointerdown', down)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
    return () => {
      el.removeEventListener('pointerdown', down)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      finish?.()
    }
  }, [ref, on, stops])
}
