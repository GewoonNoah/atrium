import { useSyncExternalStore } from 'react'

const TICK_MS = 15_000
let now = Date.now()
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

/** Redraws everything that shows a time, for example after the clock format changed. */
export function refreshNow(): void {
  now = Date.now()
  listeners.forEach((l) => l())
}

/** Runs only while the window can be seen: nobody reads the time in a window in the tray. */
function run(): void {
  clearInterval(timer)
  timer = undefined
  if (listeners.size > 0 && document.visibilityState === 'visible')
    timer = setInterval(refreshNow, TICK_MS)
}

function onVisibility(): void {
  run()
  if (timer) refreshNow()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', onVisibility)
    run()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    document.removeEventListener('visibilitychange', onVisibility)
    run()
  }
}

/**
 * Shared clock for relative times and snoozes; one timer for the whole app. It is for what is on
 * the screen, because it stands still while the window is hidden.
 */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now)
}
