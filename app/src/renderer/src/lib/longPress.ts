import { haptic, hapticOnRelease } from './haptics'

const DELAY_MS = 550
const SLOP = 10
/** What has a menu of its own under the right mouse button. */
const HAS_MENU = '.row-wrap, .msg, .gif-tile'

/**
 * Safari on a phone or tablet never sends `contextmenu`, so holding a finger on a chat or message
 * would do nothing there. This sends it. Where the browser does it itself, that one counts.
 */
export function watchLongPress(root: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let from: { x: number; y: number; id: number } | null = null
  let held = false
  let opened = false

  const stop = (): void => {
    clearTimeout(timer)
    from = null
  }
  /** On an iPhone a tick is a click as well (lib/haptics.ts), and not the one of letting go. */
  const tick = (play: () => void): void => {
    const was = held
    held = false
    play()
    held = was
  }
  const down = (event: PointerEvent): void => {
    stop()
    held = opened = false
    const target = event.target as Element | null
    if (event.pointerType !== 'touch' || !event.isPrimary || !target?.closest?.(HAS_MENU)) return
    from = { x: event.clientX, y: event.clientY, id: event.pointerId }
    timer = setTimeout(() => {
      from = null
      held = true
      opened = !target.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
        }),
      )
      if (opened) tick(haptic)
    }, DELAY_MS)
  }
  const move = (event: PointerEvent): void => {
    if (!from || event.pointerId !== from.id) return
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > SLOP) stop()
  }
  const up = (): void => {
    stop()
    if (held && opened) tick(hapticOnRelease)
  }
  // Android sends its own, sooner than ours. After the page had it, it is clear whether a menu came.
  const menu = (event: Event): void => {
    const byFinger = from !== null
    stop()
    if (byFinger) setTimeout(() => event.defaultPrevented && haptic())
  }
  // Letting go after the menu opened must not also open the chat.
  const click = (event: MouseEvent): void => {
    if (!held) return
    held = false
    event.preventDefault()
    event.stopPropagation()
  }

  const on = { capture: true, passive: true }
  root.addEventListener('pointerdown', down, on)
  root.addEventListener('pointermove', move, on)
  root.addEventListener('pointerup', up, on)
  root.addEventListener('pointercancel', stop, on)
  root.addEventListener('contextmenu', menu, true)
  root.addEventListener('click', click, true)
  return () => {
    stop()
    root.removeEventListener('pointerdown', down, on)
    root.removeEventListener('pointermove', move, on)
    root.removeEventListener('pointerup', up, on)
    root.removeEventListener('pointercancel', stop, on)
    root.removeEventListener('contextmenu', menu, true)
    root.removeEventListener('click', click, true)
  }
}
