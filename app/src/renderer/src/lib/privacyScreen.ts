import { useStore } from '@/store'
import { isPane } from './page'

/** How often to look again: no event tells that a page of a mailbox in the window lost the keys. */
const CHECK_MS = 2000
/** A file that is dragged in comes from another program, which is in front until it is dropped. */
const DRAG_MS = 1500

/** In a browser nobody can say more than whether this page has the keys. */
const inFront = async (): Promise<boolean> => (await window.atrium?.inFront?.()) ?? hasKeys()

/** A pane is in front together with the window around it. */
const hasKeys = (): boolean => (isPane ? window.parent : window).document.hasFocus()

/**
 * Whether the window is hidden: not in front, and nobody is dragging something to it. `dragged` is
 * how long ago something was dragged over it.
 */
export const isAway = (front: boolean, dragged: number): boolean => !front && dragged >= DRAG_MS

/**
 * The privacy screen: with the setting on, <html> has `data-away` while Atrium is not the window
 * in front, and the styles blur everything. It is back the moment the window gets the keys.
 */
export function startPrivacyScreen(): void {
  const root = document.documentElement
  let on = false
  let timer: ReturnType<typeof setInterval> | undefined
  let lastDrag = 0
  /** A newer answer, or the window coming back, makes an older one count no more. */
  let ticket = 0

  const show = (): void => {
    ticket += 1
    delete root.dataset.away
  }
  const check = async (): Promise<void> => {
    ticket += 1
    const mine = ticket
    const front = hasKeys() || (await inFront().catch(() => false))
    if (mine !== ticket || !on) return
    if (isAway(front, Date.now() - lastDrag)) root.dataset.away = ''
    else delete root.dataset.away
  }
  // The keys may only have gone to a page inside the window; the answer says so a moment later.
  const left = (): void => void setTimeout(() => void check(), 80)
  const dragged = (): void => {
    lastDrag = Date.now()
    show()
  }

  const apply = (wanted: boolean): void => {
    if (wanted === on) return
    on = wanted
    if (on) {
      window.addEventListener('focus', show)
      window.addEventListener('blur', left)
      window.addEventListener('dragover', dragged)
      timer = setInterval(() => void check(), CHECK_MS)
      void check()
    } else {
      window.removeEventListener('focus', show)
      window.removeEventListener('blur', left)
      window.removeEventListener('dragover', dragged)
      clearInterval(timer)
      show()
    }
  }
  apply(useStore.getState().prefs.privacyScreen)
  useStore.subscribe((state) => apply(state.prefs.privacyScreen))
}
