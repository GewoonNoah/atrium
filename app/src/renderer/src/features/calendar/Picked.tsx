import { X } from 'lucide-react'
import { useCallback, useEffect } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { useStore } from '@/store'
import { usePicked } from '@/store/calendarPicked'
import { useEventColor } from './colors'
import { dayText, titleOf } from './text'

/** The classes of an event that is chosen, or that the mouse has hold of. */
export function useMarks(): (e: CalendarItem) => string {
  const picked = usePicked((s) => s.events)
  const held = usePicked((s) => s.held)
  return useCallback(
    (e) => `${picked.some((p) => p.id === e.id) ? ' picked' : ''}${held.has(e.id) ? ' held' : ''}`,
    [picked, held],
  )
}

/** How many events are chosen, and a way out. */
export function PickedBar() {
  const count = usePicked((s) => s.events.length)
  const { clear } = usePicked.getState()
  const open = count > 0
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      const s = useStore.getState()
      if (e.key !== 'Escape' || s.dialog || s.paletteOpen || usePicked.getState().held.size) return
      e.preventDefault()
      e.stopPropagation()
      clear()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, clear])
  if (!open) return null
  return (
    <div className="cal-picked">
      <b role="status">{`${count} selected`}</b>
      <span>Drag one to move them all</span>
      <button
        type="button"
        className="icon-btn small"
        aria-label="Clear selection"
        title="Clear selection (Esc)"
        onClick={clear}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  )
}

/** Beside the mouse while an event goes to another day. */
export function DragGhost() {
  const ghost = usePicked((s) => s.ghost)
  const colorOf = useEventColor()
  if (!ghost) return null
  const { event, count, x, y, day } = ghost
  return (
    <div
      className="cal-ghost"
      style={{ ...colorOf(event), translate: `${x + 12}px ${y + 10}px` }}
      aria-hidden="true"
    >
      <b className="truncate">{count > 1 ? `${count} events` : titleOf(event)}</b>
      {day !== null && <span>{dayText(day)}</span>}
    </div>
  )
}
