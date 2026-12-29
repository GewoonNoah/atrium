import { create } from 'zustand'
import type { CalendarItem } from '@/api/calendar'

interface PickedState {
  /** The events that were chosen with Shift, to move together. */
  events: readonly CalendarItem[]
  /** The ids of what the mouse has hold of. */
  held: ReadonlySet<string>
  /** What goes along with the mouse to another day. `day` is the one below it. */
  ghost: { event: CalendarItem; count: number; x: number; y: number; day: number | null } | null

  toggle(event: CalendarItem): void
  clear(): void
  /** Lets go of what is no longer there or cannot be changed, and takes over what is different. */
  keep(shown: readonly CalendarItem[]): void
}

const NOTHING: ReadonlySet<string> = new Set()

export const usePicked = create<PickedState>()((set, get) => ({
  events: [],
  held: NOTHING,
  ghost: null,

  toggle(event) {
    const { events } = get()
    const rest = events.filter((e) => e.id !== event.id)
    set({ events: rest.length < events.length ? rest : [...events, event] })
  },
  clear() {
    if (get().events.length) set({ events: [] })
  },
  keep(shown) {
    const { events } = get()
    if (!events.length) return
    const known = new Map(shown.map((e) => [e.id, e]))
    const next = events.flatMap((e) => known.get(e.id) ?? []).filter((e) => e.can_edit)
    if (next.length !== events.length || next.some((e, i) => e !== events[i])) set({ events: next })
  },
}))

/** What goes along with this event: everything that was chosen, when it is one of those. */
export function groupOf(event: CalendarItem, shift: boolean): readonly CalendarItem[] {
  const { events } = usePicked.getState()
  if (events.some((e) => e.id === event.id)) return events
  return shift ? [...events, event] : [event]
}

export const letGo = (): void => usePicked.setState({ held: NOTHING, ghost: null })
