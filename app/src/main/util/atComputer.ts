/** Somebody who does nothing for this long has walked away. */
export const AWAY_AFTER_S = 120

interface Power {
  getSystemIdleTime(): number
  getSystemIdleState(idleThreshold: number): 'active' | 'idle' | 'locked' | 'unknown'
}

/**
 * Tells whether somebody uses the computer now, in any app. Some Linux desktops never say how long
 * nobody touched it: that stays 0 there, also when everybody went home. Until it was something else
 * once, only a window of Atrium in front counts.
 */
export function watchComputer(power: Power): (inFront: boolean) => boolean {
  let tells = false
  return (inFront) => {
    tells ||= power.getSystemIdleTime() > 0
    return tells ? power.getSystemIdleState(AWAY_AFTER_S) === 'active' : inFront
  }
}
