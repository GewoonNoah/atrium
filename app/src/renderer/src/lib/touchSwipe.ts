import { createSpeed, FLICK, stretch } from './glide'
import { haptic, hapticOnRelease } from './haptics'
import { SWIPE_AT, type ChatGesture } from './quick'

/** The finger has to go this far before it counts as a swipe and not as a tap. */
const SLOP = 10
/** Here a phone has a swipe of its own, for Back. */
const EDGE = 24
/** Beyond the point where letting go counts, a message goes at most this much further. */
const BEYOND = 90
/** How much of the row has to be swiped for the first button to go off by itself. */
const FULL = 0.55
/** And at least this much further than where the buttons are open. */
const PAST_OPEN = 48
/** Going back takes a little more, so a finger on the line does not make it flicker and tick. */
const BACK = 12

export type Direction = 'left' | 'right'

export interface TouchSwipe {
  down: (event: PointerLike) => void
  move: (event: PointerLike) => void
  up: (event: PointerLike) => void
  cancel: () => void
}

type PointerLike = Pick<
  PointerEvent,
  'pointerId' | 'pointerType' | 'isPrimary' | 'clientX' | 'clientY' | 'timeStamp'
>

const directionOf = (offset: number): Direction => (offset < 0 ? 'left' : 'right')

/**
 * One finger sideways. `onMove` gets how far it went, without the first bit that decides that this
 * is a swipe. Scrolling up and down stays with the browser (touch-action: pan-y), which then
 * cancels the pointer.
 */
function followFinger(on: {
  start: (event: PointerLike) => boolean
  move: (way: number, event: PointerLike) => void
  end: (event: PointerLike | null) => void
}): TouchSwipe {
  let from: { id: number; x: number; y: number } | null = null
  let sideways = false
  const stop = (event: PointerLike | null): void => {
    const was = sideways
    from = null
    sideways = false
    if (was) on.end(event)
  }
  return {
    down(event) {
      stop(null)
      if (event.pointerType !== 'touch' || !event.isPrimary || !on.start(event)) return
      from = { id: event.pointerId, x: event.clientX, y: event.clientY }
    },
    move(event) {
      if (!from || event.pointerId !== from.id) return
      const dx = event.clientX - from.x
      if (!sideways) {
        const dy = event.clientY - from.y
        if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) return stop(null)
        if (Math.abs(dx) <= SLOP) return
        sideways = true
        from.x += Math.sign(dx) * SLOP
      }
      on.move(event.clientX - from.x, event)
    },
    up(event) {
      if (from && event.pointerId === from.id) stop(event)
    },
    cancel: () => stop(null),
  }
}

const atEdge = (event: PointerLike): boolean =>
  event.clientX < EDGE || event.clientX > window.innerWidth - EDGE

/**
 * Over a message: `onDone` comes when the finger lets go far enough, and it always goes back, for
 * which `onMove` also gets the speed of the finger.
 */
export function createTouchSwipe(
  allows: (direction: Direction) => boolean,
  onMove: (offset: number, speed: number) => void,
  onDone: (direction: Direction) => void,
): TouchSwipe {
  let offset = 0
  const speed = createSpeed()
  return followFinger({
    start(event) {
      speed.start(event.timeStamp, event.clientX)
      return !atEdge(event)
    },
    move(way, event) {
      speed.add(event.timeStamp, event.clientX)
      const far = Math.abs(way)
      const shown = Math.min(SWIPE_AT, far) + stretch(far - SWIPE_AT, BEYOND)
      const next = way !== 0 && allows(directionOf(way)) ? Math.sign(way) * shown : 0
      if (next === offset) return
      if (Math.abs(offset) < SWIPE_AT && Math.abs(next) >= SWIPE_AT) haptic() // Letting go counts from here.
      offset = next
      onMove(offset, 0)
    },
    end(event) {
      const done = event && Math.abs(offset) >= SWIPE_AT ? directionOf(offset) : null
      if (offset !== 0) onMove(0, event ? speed.now(event.timeStamp) : 0)
      offset = 0
      if (!done) return
      hapticOnRelease()
      onDone(done)
    },
  })
}

export interface RowSwipe extends TouchSwipe {
  /** Shuts the buttons. */
  close: () => void
  isOpen: () => boolean
}

/**
 * Over a chat, as in WhatsApp: a short swipe opens the buttons beside it, and they stay; a long one
 * does what the first button does. While the finger is down the row stays right under it.
 */
export function createRowSwipe(on: {
  /** How wide the buttons on that side are together, 0 when there are none. */
  room: (direction: Direction) => number
  /** The width of the row. */
  width: () => number
  /**
   * `full`: letting go now does the first action. `held`: the finger is still on it. Without it the
   * row goes on by itself, from the speed that the finger had.
   */
  move: (offset: number, full: boolean, held: boolean, speed: number) => void
  done: (direction: Direction, speed: number) => void
  /** Where the row is on the screen, for a finger that takes it while it still moves. */
  place?: () => number
}): RowSwipe {
  /** Where it stands when no finger is on it. */
  let rest = 0
  let offset = 0
  let full = false
  /** Where the row was when the finger took it. */
  let taken: number | null = null
  const speed = createSpeed()

  const settle = (to: number, by = 0): void => {
    rest = offset = to
    full = false
    on.move(to, false, false, by)
  }
  const finger = followFinger({
    start(event) {
      // Beside an open row the edge of the screen is where its buttons are.
      if (rest === 0 && atEdge(event)) return false
      speed.start(event.timeStamp, event.clientX)
      taken = null
      return true
    },
    move(way, event) {
      speed.add(event.timeStamp, event.clientX)
      taken ??= on.place?.() ?? rest
      let next = taken + way
      // One movement closes it; the other side needs a new one.
      if (taken !== 0 && Math.sign(next) !== Math.sign(taken)) next = 0
      const room = next === 0 ? 0 : on.room(directionOf(next))
      if (room === 0) next = 0
      const width = on.width()
      next = Math.max(-width, Math.min(width, next))
      const line = Math.max(width * FULL, room + PAST_OPEN) - (full ? BACK : 0)
      const now = next !== 0 && Math.abs(next) >= line
      if (now !== full) haptic()
      full = now
      offset = next
      on.move(offset, full, true, 0)
    },
    end(event) {
      if (offset === 0) return settle(0)
      const side = directionOf(offset)
      const by = event ? speed.now(event.timeStamp) : 0
      if (event && full) {
        rest = offset = 0
        full = false
        hapticOnRelease()
        return on.done(side, by)
      }
      const room = on.room(side)
      const open =
        Math.abs(by) > FLICK ? Math.sign(by) === Math.sign(offset) : Math.abs(offset) > room / 2
      if (event && open && rest === 0) haptic()
      settle(event ? (open ? Math.sign(offset) * room : 0) : rest, by)
    },
  })
  return {
    ...finger,
    close: () => {
      if (rest !== 0) settle(0)
    },
    isOpen: () => rest !== 0,
  }
}

/**
 * What a finger does to a chat in the list. The settings start at "nothing", for trackpads; until
 * one of the two is chosen, a phone does what people know from other apps.
 */
export function touchGesture(
  direction: Direction,
  prefs: { rowSwipeLeft: ChatGesture; rowSwipeRight: ChatGesture },
): ChatGesture {
  if (prefs.rowSwipeLeft === 'none' && prefs.rowSwipeRight === 'none')
    return direction === 'left' ? 'archive' : 'read'
  return direction === 'left' ? prefs.rowSwipeLeft : prefs.rowSwipeRight
}
