import type { AtriumBridge } from '@shared/ipc'
import { isPane } from './page'

/**
 * Imported first by main.tsx. The desktop shell gives its bridge only to the page of the window, so
 * a pane borrows it from there. What is about the whole window stays with that page.
 */

const nothing = (): void => undefined
const never = (): (() => void) => nothing

/** Which pane shows the page of a web mailbox: another one must not take it away. */
interface Shown {
  atriumMailPane?: Window
}

/** The bridge of the window, as a pane may use it. `frame` is where the pane is in the window. */
export function paneBridge(
  up: AtriumBridge,
  page: Window,
  frame: () => DOMRect,
  around: Shown,
): AtriumBridge {
  const stops = new Set<() => void>()
  /** The window lives longer than the pane, so what listens there has to go with the pane. */
  const borrowed =
    <T>(on: (listener: (value: T) => void) => () => void) =>
    (listener: (value: T) => void): (() => void) => {
      const stop = on(listener)
      stops.add(stop)
      return () => {
        if (stops.delete(stop)) stop()
      }
    }
  const hideMail = (): void => {
    if (around.atriumMailPane !== page) return
    around.atriumMailPane = undefined
    up.mailWebHide()
  }
  page.addEventListener('pagehide', () => {
    for (const stop of stops) stop()
    stops.clear()
    hideMail()
  })
  return {
    ...up,
    onCoreStatus: borrowed(up.onCoreStatus),
    onSpeechState: borrowed(up.onSpeechState),
    onLeaveFile: borrowed<void>(up.onLeaveFile),
    onUpdateState: borrowed(up.onUpdateState),
    onMailWebState: borrowed(up.onMailWebState),
    onTalk: never,
    onComputerLock: never,
    onNotificationClick: never,
    onMailWebRecent: never,
    onMailWebPhotos: never,
    onMailto: never,
    onShared: never,
    setBadgeCount: nothing,
    setBusy: nothing,
    setLocked: nothing,
    setTheme: nothing,
    setWindowColors: nothing,
    setAppIcon: nothing,
    // The window grows as a whole, and its panes with it.
    setZoom: nothing,
    mailWebShow: (id, bounds) => {
      const { x, y } = frame()
      around.atriumMailPane = page
      up.mailWebShow(id, { ...bounds, x: bounds.x + x, y: bounds.y + y })
    },
    mailWebHide: hideMail,
  }
}

const up = isPane ? window.parent.atrium : undefined
if (up)
  window.atrium = paneBridge(
    up,
    window,
    () => window.frameElement?.getBoundingClientRect() ?? new DOMRect(),
    window.parent as Shown,
  )
