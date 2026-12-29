/** How a finger moves things, and how they go on when it lets go. */

/** The speed is that of the last bit, in ms: one event alone says too little. */
const RECENT = 100
/** A finger that held still for this long before it let go has no speed left. */
const STILL = 60
/** Faster than this, in px per ms, goes on to the next place, however short it was. */
export const FLICK = 0.35
/** How long letting go takes, in ms. */
const LEAST = 180
const MOST = 340
/** The part of the way that the speed of the finger would cover is this many times the whole. */
const CARRY = 3

export interface Speed {
  start: (at: number, place: number) => void
  add: (at: number, place: number) => void
  /** In px per ms, with the direction as its sign. */
  now: (at: number) => number
}

export function createSpeed(): Speed {
  let seen: { at: number; place: number }[] = []
  return {
    start(at, place) {
      seen = [{ at, place }]
    },
    add(at, place) {
      seen.push({ at, place })
      while (seen.length > 2 && at - seen[0]!.at > RECENT) seen.shift()
    },
    now(at) {
      const first = seen[0]
      const last = seen.at(-1)
      if (!first || !last || last.at <= first.at || at - last.at > STILL) return 0
      return (last.place - first.place) / (last.at - first.at)
    },
  }
}

/**
 * Past the end of the way things follow less and less, and never further than `room`: that feels
 * like elastic, where a hard stop feels broken.
 */
export const stretch = (over: number, room: number): number =>
  over <= 0 ? 0 : room * (1 - 1 / ((over * 0.55) / room + 1))

export interface Glide {
  ms: number
  easing: string
}

/**
 * The rest of the way after letting go. It begins as fast as the finger was, so there is no moment in
 * which it stops or jumps, and it ends softly. `speed` has the same sign as `distance` when the
 * finger already went that way.
 */
export function glide(distance: number, speed = 0): Glide {
  const far = Math.abs(distance)
  const toward = far === 0 ? 0 : speed * Math.sign(distance)
  const ms = toward > 0 ? Math.max(LEAST, Math.min(MOST, (CARRY * far) / toward)) : 280
  // How steep the curve begins: 1 is as fast as going all the way at one speed.
  const steep = toward > 0 ? Math.max(1.5, Math.min(5, (toward * ms) / far)) : 2.5
  return { ms: Math.round(ms), easing: `cubic-bezier(0.2, ${(steep * 0.2).toFixed(2)}, 0.2, 1)` }
}

/** How many places of this width further it goes, for pages that a finger pulled `offset` aside. */
export function pagesOn(offset: number, width: number, speed: number, most: number): number {
  if (width <= 0) return 0
  const way = -offset / width
  const to =
    Math.abs(speed) < FLICK ? Math.round(way) : speed < 0 ? Math.ceil(way) : Math.floor(way)
  // Not -0.
  return Math.max(-most, Math.min(most, to)) || 0
}

/** For styles that let something glide: `transition: transform var(--glide) var(--glide-ease)`. */
export function setGlide(el: HTMLElement, { ms, easing }: Glide): void {
  el.style.setProperty('--glide', `${ms}ms`)
  el.style.setProperty('--glide-ease', easing)
}

export const lessMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Where something is on the screen right now, also halfway a transition. */
export const shiftOf = (el: Element | null | undefined): number =>
  el ? new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 : 0
