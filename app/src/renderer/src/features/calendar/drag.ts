import type { MouseEvent as Click, PointerEvent } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { dayDiff } from '@/lib/time'
import { useStore } from '@/store'
import { groupOf, letGo, usePicked } from '@/store/calendarPicked'
import { moveGroup } from './move'

/** So many px is a drag, and less is a click. */
const LEAST = 5

/** Follows the mouse until the button goes up. Escape lets go. Gives a way to stop it. */
export function follow(
  e: PointerEvent,
  on: { move: (x: number, y: number) => void; drop: () => void; end: () => void },
): () => void {
  let moving = false
  let [x, y] = [e.clientX, e.clientY]
  const move = (m: globalThis.PointerEvent): void => {
    ;[x, y] = [m.clientX, m.clientY]
    if (!moving && Math.hypot(x - e.clientX, y - e.clientY) < LEAST) return
    if (!moving) document.documentElement.classList.add('cal-dragging')
    moving = true
    on.move(x, y)
  }
  // With the wheel another day comes below a mouse that stands still.
  const scroll = (): void => {
    if (moving) on.move(x, y)
  }
  const end = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', end)
    window.removeEventListener('scroll', scroll, true)
    window.removeEventListener('keydown', onKey, true)
    document.documentElement.classList.remove('cal-dragging')
    on.end()
  }
  const up = (): void => {
    end()
    if (!moving) return
    // Letting go is a click as well, which would open the event.
    const quiet = (c: MouseEvent): void => c.stopPropagation()
    window.addEventListener('click', quiet, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', quiet, true))
    on.drop()
  }
  const onKey = (k: KeyboardEvent): void => {
    if (k.key !== 'Escape') return
    k.preventDefault()
    k.stopPropagation()
    end()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', end)
  window.addEventListener('scroll', scroll, true)
  window.addEventListener('keydown', onKey, true)
  return end
}

const dayIn = (box: HTMLElement | null): number | null => (box ? Number(box.dataset.day) : null)

/** The day of the small month below the mouse. */
export const miniDayAt = (x: number, y: number): HTMLElement | null =>
  document.elementFromPoint(x, y)?.closest<HTMLElement>('.cal-mini [data-day]') ?? null

function dayAt(x: number, y: number): HTMLElement | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const box = el.closest<HTMLElement>('[data-day]')
    if (box) return box
  }
  // What lasts whole days stands above the hours, in the same columns.
  if (!document.elementFromPoint(x, y)?.closest('.cal-bars')) return null
  const columns = document.querySelectorAll<HTMLElement>('.cal-days.here > .cal-column')
  return (
    [...columns].find((c) => {
      const box = c.getBoundingClientRect()
      return x >= box.left && x < box.right
    }) ?? null
  )
}

/** Marks the day where it would land. Straight in the page, so that nothing is drawn again. */
export function markDrop(box: HTMLElement | null): void {
  for (const old of document.querySelectorAll('[data-drop]'))
    if (old !== box) old.removeAttribute('data-drop')
  box?.setAttribute('data-drop', '')
}

/** Takes an event to another day with the mouse, with everything that was chosen along with it. */
export function dragToDay(e: PointerEvent, event: CalendarItem): void {
  if (e.button !== 0 || e.pointerType !== 'mouse' || !event.can_edit) return
  const from = dayIn(dayAt(e.clientX, e.clientY))
  if (from === null) return
  const group = groupOf(event, e.shiftKey)
  const held = new Set(group.map((g) => g.id))
  let to: number | null = null
  follow(e, {
    move: (x, y) => {
      const box = dayAt(x, y)
      to = dayIn(box)
      markDrop(to === from ? null : box)
      usePicked.setState({ held, ghost: { event, count: group.length, x, y, day: to } })
    },
    drop: () => {
      if (to !== null && to !== from) moveGroup(group, dayDiff(from, to))
    },
    end: () => {
      markDrop(null)
      letGo()
    },
  })
}

/** Opens an event, or with Shift chooses it to move along with others. */
export function clickEvent(e: Click, event: CalendarItem): void {
  const { toggle, clear } = usePicked.getState()
  if (!e.shiftKey) {
    clear()
    return useStore.getState().openDialog({ type: 'calendar-event', event })
  }
  if (event.can_edit) toggle(event)
  else if (!event.saving) useStore.getState().showToast('You cannot change this event')
}
