import { SWIPE_AT, type ChatGesture } from './quick'

/** The finger has to go this far before it counts as a swipe and not as a tap. */
const SLOP = 10
/** Here a phone has a swipe of its own, for Back. */
const EDGE = 24
/** Beyond the point where letting go counts, the row follows the finger less and less. */
const LOOSE = 0.4

type Direction = 'left' | 'right'

export interface TouchSwipe {
  down: (event: PointerLike) => void
  move: (event: PointerLike) => void
  up: (event: PointerLike) => void
  cancel: () => void
}

type PointerLike = Pick<
  PointerEvent,
  'pointerId' | 'pointerType' | 'isPrimary' | 'clientX' | 'clientY'
>

/**
 * One finger sideways over a chat or message. `onMove` gets how far to shift it, 0 when it is over;
 * `onDone` comes when the finger lets go far enough. Scrolling up and down stays with the browser
 * (touch-action: pan-y), which then cancels the pointer.
 */
export function createTouchSwipe(
  allows: (direction: Direction) => boolean,
  onMove: (offset: number) => void,
  onDone: (direction: Direction) => void,
): TouchSwipe {
  let from: { id: number; x: number; y: number } | null = null
  let offset = 0
  const cancel = (): void => {
    from = null
    if (offset !== 0) onMove(0)
    offset = 0
  }
  return {
    down(event) {
      cancel()
      if (event.pointerType !== 'touch' || !event.isPrimary) return
      if (event.clientX < EDGE || event.clientX > window.innerWidth - EDGE) return
      from = { id: event.pointerId, x: event.clientX, y: event.clientY }
    },
    move(event) {
      if (!from || event.pointerId !== from.id) return
      const dx = event.clientX - from.x
      if (offset === 0) {
        const dy = event.clientY - from.y
        if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) return cancel()
        if (Math.abs(dx) <= SLOP) return
      }
      const way = Math.max(0, Math.abs(dx) - SLOP)
      const shown = way <= SWIPE_AT ? way : SWIPE_AT + (way - SWIPE_AT) * LOOSE
      const next = way > 0 && allows(dx < 0 ? 'left' : 'right') ? Math.sign(dx) * shown : 0
      if (next === offset) return
      // The phone gives a small tick where letting go starts to count.
      if (Math.abs(offset) < SWIPE_AT && Math.abs(next) >= SWIPE_AT) navigator.vibrate?.(8)
      offset = next
      onMove(offset)
    },
    up(event) {
      if (!from || event.pointerId !== from.id) return
      const done = Math.abs(offset) >= SWIPE_AT ? (offset < 0 ? 'left' : 'right') : null
      cancel()
      if (done) onDone(done)
    },
    cancel,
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
