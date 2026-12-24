import { SWIPE_AT, type ChatGesture } from './quick'

/** The finger has to go this far before it counts as a swipe and not as a tap. */
const SLOP = 10
/** Here a phone has a swipe of its own, for Back. */
const EDGE = 24
/** Beyond the point where letting go counts, a message follows the finger less and less. */
const LOOSE = 0.4
/** Pixels in a millisecond: a flick opens or closes the buttons, however short it is. */
const FLICK = 0.35
/** How much of the row has to be swiped for the first button to go off by itself. */
const FULL = 0.55
/** And at least this much further than where the buttons are open. */
const PAST_OPEN = 48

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
/** The phone gives a small tick where letting go starts to count. */
const tick = (): void => void navigator.vibrate?.(8)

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

/** Over a message: `onDone` comes when the finger lets go far enough, and it always goes back. */
export function createTouchSwipe(
  allows: (direction: Direction) => boolean,
  onMove: (offset: number) => void,
  onDone: (direction: Direction) => void,
): TouchSwipe {
  let offset = 0
  return followFinger({
    start: (event) => !atEdge(event),
    move(way) {
      const far = Math.abs(way)
      const shown = far <= SWIPE_AT ? far : SWIPE_AT + (far - SWIPE_AT) * LOOSE
      const next = way !== 0 && allows(directionOf(way)) ? Math.sign(way) * shown : 0
      if (next === offset) return
      if (Math.abs(offset) < SWIPE_AT && Math.abs(next) >= SWIPE_AT) tick()
      offset = next
      onMove(offset)
    },
    end(event) {
      const done = event && Math.abs(offset) >= SWIPE_AT ? directionOf(offset) : null
      if (offset !== 0) onMove(0)
      offset = 0
      if (done) onDone(done)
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
  /** `full`: letting go now does the first action. `held`: the finger is still on it. */
  move: (offset: number, full: boolean, held: boolean) => void
  done: (direction: Direction) => void
}): RowSwipe {
  /** Where it stands when no finger is on it. */
  let rest = 0
  let offset = 0
  let full = false
  let last = { x: 0, at: 0 }
  let speed = 0

  const settle = (to: number): void => {
    rest = offset = to
    full = false
    speed = 0
    on.move(to, false, false)
  }
  const finger = followFinger({
    start(event) {
      // Beside an open row the edge of the screen is where its buttons are.
      if (rest === 0 && atEdge(event)) return false
      last = { x: event.clientX, at: event.timeStamp }
      speed = 0
      return true
    },
    move(way, event) {
      const passed = event.timeStamp - last.at
      if (passed > 0) {
        speed = (event.clientX - last.x) / passed
        last = { x: event.clientX, at: event.timeStamp }
      }
      let next = rest + way
      // One movement closes it; the other side needs a new one.
      if (rest !== 0 && Math.sign(next) !== Math.sign(rest)) next = 0
      const room = next === 0 ? 0 : on.room(directionOf(next))
      if (room === 0) next = 0
      const width = on.width()
      next = Math.max(-width, Math.min(width, next))
      const now = next !== 0 && Math.abs(next) >= Math.max(width * FULL, room + PAST_OPEN)
      if (now !== full) tick()
      full = now
      offset = next
      on.move(offset, full, true)
    },
    end(event) {
      if (offset === 0) return settle(0)
      const side = directionOf(offset)
      if (event && full) {
        rest = offset = 0
        full = false
        return on.done(side)
      }
      const room = on.room(side)
      // The finger can have stopped before it let go.
      const flick = event && event.timeStamp - last.at < 80 && Math.abs(speed) > FLICK ? speed : 0
      const open = flick ? Math.sign(flick) === Math.sign(offset) : Math.abs(offset) > room / 2
      settle(event ? (open ? Math.sign(offset) * room : 0) : rest)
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
