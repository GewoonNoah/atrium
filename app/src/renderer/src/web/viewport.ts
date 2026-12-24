import { isInstalled } from './installed'

/** Smaller differences are bars of the browser, not a keyboard. */
const KEYBOARD = 80
const LOOK_AGAIN_MS = 400

/** Opened from the home screen of an iPhone. Nobody can resize that window, unlike on an iPad. */
const onIPhone = (): boolean => /iPhone|iPod/.test(navigator.userAgent) && isInstalled()

/** Is a field in use that an on-screen keyboard belongs to? */
const isWriting = (): boolean =>
  !!document.activeElement?.matches(
    'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="file"], [type="color"])',
  )

/**
 * Keeps the message field above the on-screen keyboard. Safari lays the keyboard over the page
 * instead of making the page smaller; there the app takes the height that is still visible, and
 * leaves no room for the home bar, which is under the keyboard then.
 *
 * Opened from the home screen an iPhone can make the page smaller too, with the room for the home
 * bar still in it, and leave it that small after the keyboard has gone, 100dvh as well. So the app
 * remembers how tall the page was without a keyboard.
 */
export function followKeyboard(): () => void {
  const view = window.visualViewport
  if (!view) return () => undefined
  const { style, dataset } = document.documentElement
  const iPhone = onIPhone()
  const tallest = new Map<number, number>() // by width: upright and on its side
  let again: ReturnType<typeof setTimeout> | undefined

  if (iPhone) {
    // Lay the keyboard over the page in every version of iOS, so that the page keeps its height.
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')
    if (meta) meta.content = meta.content.replace(/,\s*interactive-widget=[\w-]+/, '')
  }

  const fullHeight = (): number => {
    const { innerWidth: width, innerHeight: height, screen } = window
    if (!iPhone) {
      if (!tallest.has(width)) tallest.clear() // another window size starts anew
      tallest.set(width, Math.max(height, tallest.get(width) ?? 0))
      return isWriting() ? tallest.get(width)! : height
    }
    const short = Math.min(screen.width, screen.height)
    const long = Math.max(screen.width, screen.height)
    const known = tallest.get(width) ?? 0
    // While the phone turns, the new width can come with the old height.
    if (height <= known || height > (width > short ? short : long)) return known || height
    tallest.set(width, height)
    return height
  }
  const reset = (): void => {
    style.removeProperty('--app-height')
    style.removeProperty('--safe-bottom')
    delete dataset.keyboard
  }
  const fit = (): void => {
    clearTimeout(again)
    // Zoomed in with two fingers the visible part is smaller too, but nothing covers the page.
    if (view.scale >= 1.05) return reset()
    const full = fullHeight()
    if (full - view.height <= KEYBOARD) return reset()
    if (iPhone) again = setTimeout(fit, LOOK_AGAIN_MS) // iOS does not always tell that it closed
    if (iPhone && !isWriting()) {
      reset()
      style.setProperty('--app-height', `${full}px`)
    } else {
      style.setProperty('--app-height', `${Math.round(view.height)}px`)
      style.setProperty('--safe-bottom', '0px')
      dataset.keyboard = ''
    }
    window.scrollTo(0, 0)
  }
  view.addEventListener('resize', fit)
  view.addEventListener('scroll', fit)
  window.addEventListener('resize', fit)
  window.addEventListener('pageshow', fit)
  document.addEventListener('visibilitychange', fit)
  fit()
  return () => {
    clearTimeout(again)
    view.removeEventListener('resize', fit)
    view.removeEventListener('scroll', fit)
    window.removeEventListener('resize', fit)
    window.removeEventListener('pageshow', fit)
    document.removeEventListener('visibilitychange', fit)
    reset()
  }
}
