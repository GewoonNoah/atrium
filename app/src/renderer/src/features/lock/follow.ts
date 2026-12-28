import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { useCalls } from '@/calls'
import { isLocked, lockNow, markUsed, startAppLock, useLock } from '@/lib/appLock'
import { useHands } from '@/lib/handsfree'
import { isPane } from '@/lib/page'
import { panesCalling } from '@/lib/split'
import { isWebVersion } from '@/lib/web'
import { LockScreen } from './LockScreen'

/** Keys and files that must not reach the app behind the lock. */
const HELD = [
  'keydown',
  'keypress',
  'keyup',
  'copy',
  'cut',
  'paste',
  'dragenter',
  'dragover',
  'drop',
] as const

/** sw.js reads this: with a passcode, what a phone shows while Atrium is closed names nobody. */
async function tellWorker(on: boolean): Promise<void> {
  if (!isWebVersion || typeof caches === 'undefined') return
  if (!on) return void (await caches.delete('atrium-lock'))
  const cache = await caches.open('atrium-lock')
  await cache.put('/lock', new Response('Unlock to see what is new'))
}

/**
 * The lock has a page of its own beside the app, which stays as it is behind it: what you were
 * writing, a call and new messages go on. `data-locked` on <html> hides everything else (lock.css).
 */
export function startLock(): void {
  // Before the listeners of the app, so that none of those hears what happens on the lock.
  for (const type of HELD) {
    window.addEventListener(
      type,
      (event) => {
        if (!isLocked()) return
        event.stopImmediatePropagation()
        if (event instanceof DragEvent) event.preventDefault()
      },
      true,
    )
  }
  startAppLock(() => useCalls.getState().mine !== null || panesCalling())

  // The one of the window lies over its panes too.
  if (!isPane) {
    const place = document.createElement('div')
    place.className = 'app-lock'
    document.body.append(place)
    createRoot(place).render(createElement(LockScreen))
  }

  let talked = false
  const apply = (locked: boolean): void => {
    document.documentElement.toggleAttribute('data-locked', locked)
    window.atrium?.setLocked?.(locked)
    if (locked) {
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      if (!useCalls.getState().mine)
        for (const media of document.querySelectorAll<HTMLMediaElement>('audio, video'))
          media.pause()
      talked = useHands.getState().on
      if (talked) useHands.getState().toggle()
    } else if (talked) {
      talked = false
      useHands.getState().resume()
    }
  }
  apply(isLocked())
  let { on, locked } = useLock.getState()
  void tellWorker(on).catch(() => undefined)
  useLock.subscribe((now) => {
    if (now.locked !== locked) apply((locked = now.locked))
    if (now.on !== on) void tellWorker((on = now.on)).catch(() => undefined)
  })
  // Talking is using it, also without touching anything.
  useHands.subscribe((hands, before) => {
    if (hands.phase !== before.phase && hands.phase !== 'off') markUsed()
  })
  window.atrium?.onComputerLock?.(() => void lockNow())
}
