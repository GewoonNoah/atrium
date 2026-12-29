import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { createSpeed, glide, lessMotion, pagesOn, shiftOf, stretch } from '@/lib/glide'
import { haptic, hapticOnRelease } from '@/lib/haptics'

/** A finger that goes this far to the side moves the page, and no longer presses what is below it. */
const SLOP = 8
/** Past the days that stand ready there is nothing, so the page hardly goes there. */
const BEYOND = 60

/**
 * Lets a finger pull days to the side, as in the calendar of a phone. It moves every `.cal-days` in
 * the element; the days before and after stand ready beside it. `stops` is in how many parts the
 * width can stop, and `onGo` hears how many of those it went on. Up and down stays scrolling, for
 * which the element needs `touch-action: pan-y`.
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
    const speed = createSpeed()
    let from: { id: number; x: number; y: number } | null = null
    let moving = false
    /** Where the days were when the finger took them, and where they are now. */
    let taken = 0
    let offset = 0
    /** How wide a stop is. */
    let width = 0
    /** The stop that letting go would go to. */
    let near = 0
    /** The days that move. On each of them, as a variable above them all would restyle every event. */
    let days: HTMLElement[] = []
    /** Ends the way to the next days at once, and tells where they were on that way. */
    let finish: (() => number) | null = null

    const put = (to: number, transition = 'none'): void => {
      offset = to
      for (const d of days) {
        d.style.transition = transition
        d.style.transform = `translateX(${to}px)`
      }
    }
    const take = (): void => {
      days = [...el.querySelectorAll<HTMLElement>('.cal-days')]
      width = (el.querySelector('.cal-pages')?.clientWidth ?? el.clientWidth) / stops
      for (const d of days) d.style.willChange = 'transform'
    }
    const release = (): void => {
      for (const d of days) {
        d.style.removeProperty('transition')
        d.style.removeProperty('transform')
        d.style.removeProperty('will-change')
      }
      days = []
      offset = 0
    }

    const settle = (by: number, pace: number): void => {
      const to = -by * width
      const end = (): number => {
        clearTimeout(timer)
        finish = null
        const left = shiftOf(days[0]) - to
        // The new days have to be there in the same frame in which they are back in the middle.
        if (by !== 0) flushSync(() => go.current(by))
        release()
        return left
      }
      const { ms, easing } = glide(to - offset, pace)
      const timer = setTimeout(end, lessMotion() ? 0 : ms)
      finish = end
      put(to, `transform ${ms}ms ${easing}`)
    }

    const down = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return
      // A finger that is there again before the days stand still takes them from where they are.
      taken = finish?.() ?? 0
      if (Math.abs(taken) < 1) taken = 0
      if (taken !== 0) {
        take()
        put(taken)
      }
      from = { id: e.pointerId, x: e.clientX, y: e.clientY }
      moving = false
      speed.start(e.timeStamp, e.clientX)
    }
    const move = (e: PointerEvent): void => {
      if (!from || e.pointerId !== from.id) return
      speed.add(e.timeStamp, e.clientX)
      const dx = e.clientX - from.x
      if (!moving) {
        if (Math.abs(dx) < SLOP || Math.abs(dx) < Math.abs(e.clientY - from.y)) return
        moving = true
        // Without this the days would jump over the first bit.
        from.x += Math.sign(dx) * SLOP
        if (taken === 0) take()
        near = pagesOn(taken, width, 0, stops)
        el.setPointerCapture(e.pointerId)
      }
      const way = taken + e.clientX - from.x
      const most = width * stops
      const far = Math.abs(way)
      put(Math.sign(way) * (Math.min(most, far) + stretch(far - most, BEYOND)))
      const now = pagesOn(offset, width, 0, stops)
      if (now !== near) haptic() // Letting go counts from here.
      near = now
    }
    const up = (e: PointerEvent): void => {
      if (!from || e.pointerId !== from.id) return
      from = null
      if (!moving) {
        if (taken !== 0) settle(0, 0)
        return
      }
      const pace = speed.now(e.timeStamp)
      const by = e.type === 'pointercancel' ? 0 : pagesOn(offset, width, pace, stops)
      if (by !== near) haptic()
      else if (by !== 0) hapticOnRelease()
      settle(by, pace)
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
      if (finish) finish()
      else release()
    }
  }, [ref, on, stops])
}
