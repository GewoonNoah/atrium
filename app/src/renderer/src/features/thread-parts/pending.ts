/** Presses that exclude each other: only the latest one still counts. */
export interface Line {
  latest?: object
}

/** A press on something that is not here yet: done as soon as it is, and only once. */
export function createPending(line: Line = {}) {
  let pressed = false
  const mine = {}
  return {
    press: (): void => {
      pressed = true
      line.latest = mine
    },
    /** It did not come: a later arrival must not act by surprise. */
    drop: (): void => {
      pressed = false
    },
    take: (): boolean => {
      const was = pressed && line.latest === mine
      pressed = false
      return was
    },
  }
}

/**
 * A press on the card of a large photo or video. The card makes way for the picture once it is
 * here, so what holds the card remembers the press, by the place of the file.
 */
export function createArrival() {
  let wanted = ''
  let coming = false
  return {
    press: (place: string): void => {
      wanted = place
      coming = false
    },
    /** Told what is at a place now. True once, when what was pressed is here. */
    take: (place: string, state: string | undefined): boolean => {
      if (place !== wanted) return false
      if (state === 'queued') coming = true
      // Not asked yet, or on its way. Back without the file after that, it did not come.
      if (state === 'queued' || (state && !coming)) return false
      wanted = ''
      return !state
    },
  }
}
