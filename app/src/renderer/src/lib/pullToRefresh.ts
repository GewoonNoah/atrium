import { stretch } from './glide'

/** How far the list has to come down before letting go counts. */
export const PULL_AT = 64
/** The list follows the finger less than one to one, so it feels like pulling. */
const LOOSE = 0.5
/** Once letting go counts, it comes down at most this much further. */
const BEYOND = 60
/** A finger that moves less than this has no direction yet. */
const SLOP = 4
/** After this long without a wheel event, the next one starts a new movement. */
const WHEEL_REST_MS = 200
/** Less than one notch of a mouse wheel. */
const WHEEL_AT = 80
/** What a line is in pixels, for browsers that count in lines. */
const LINE = 40

type Wheel = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'timeStamp'>

/**
 * Tells when somebody scrolls up while the list is already at its top. A movement that only arrives
 * there does not count, or every quick scroll to the top would, with how a trackpad rolls on.
 */
export function createWheelPull(): (event: Wheel, atTop: boolean) => boolean {
  let last = -Infinity
  let counts = false
  let up = 0
  return (event, atTop) => {
    // With Ctrl it zooms.
    if (event.ctrlKey) return false
    if (event.timeStamp - last > WHEEL_REST_MS) {
      counts = atTop
      up = 0
    }
    last = event.timeStamp
    if (!atTop || event.deltaY > 0) counts = false
    if (!counts || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return false
    up -= event.deltaY * (event.deltaMode === 0 ? 1 : LINE)
    if (up < WHEEL_AT) return false
    counts = false // Once for each movement.
    return true
  }
}

export interface TouchPull {
  down: (x: number, y: number, atTop: boolean) => void
  /** True when the finger pulls the list, so the browser must not scroll. */
  move: (x: number, y: number) => boolean
  up: () => void
  cancel: () => void
}

/** One finger that pulls the list down from its top. `move` gets how far the list comes down. */
export function createTouchPull(on: {
  move: (offset: number, ready: boolean) => void
  done: () => void
}): TouchPull {
  let from: { x: number; y: number } | null = null
  let pulling = false
  let offset = 0
  const stop = (): void => {
    if (pulling) on.move(0, false)
    from = null
    pulling = false
    offset = 0
  }
  return {
    down(x, y, atTop) {
      stop()
      if (atTop) from = { x, y }
    },
    move(x, y) {
      if (!from) return false
      const down = y - from.y
      if (!pulling) {
        const aside = Math.abs(x - from.x)
        if (Math.max(Math.abs(down), aside) < SLOP) return false
        // Up scrolls the list, and sideways is for the row.
        if (down <= aside) {
          from = null
          return false
        }
        pulling = true
      }
      const way = Math.max(0, down * LOOSE)
      offset = Math.min(PULL_AT, way) + stretch(way - PULL_AT, BEYOND)
      on.move(offset, offset >= PULL_AT)
      return true
    },
    up() {
      const done = pulling && offset >= PULL_AT
      stop()
      if (done) on.done()
    },
    cancel: stop,
  }
}
