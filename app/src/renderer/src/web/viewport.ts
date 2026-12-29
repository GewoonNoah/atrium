import { isInstalled } from './installed'

/** Smaller differences are bars of the browser, not a keyboard. */
const KEYBOARD = 80
const LOOK_AGAIN_MS = 400

/**
 * The bar of iOS with the arrows and the check mark, with the room around it: about 67 on iOS 26.
 * The row with suggestions is lower, so a keyboard without that row is not taken for this.
 */
const BAR = { min: 58, max: 76 }
const KEYBOARDS_KEY = 'atrium.keyboards'
const FORGET_MS = 7 * 24 * 60 * 60 * 1000

/** The highest keyboard that iOS told, by the width of the page, and when it last did. */
type Keyboards = Record<string, { height: number; at: number }>

function readKeyboards(): Keyboards {
  try {
    return (JSON.parse(localStorage.getItem(KEYBOARDS_KEY) ?? '{}') as Keyboards | null) ?? {}
  } catch {
    return {}
  }
}

function saveKeyboards(keyboards: Keyboards): void {
  try {
    localStorage.setItem(KEYBOARDS_KEY, JSON.stringify(keyboards))
  } catch {
    // Then only until the app closes.
  }
}

/** Opened from the home screen of an iPhone. Nobody can resize that window, unlike on an iPad. */
const onIPhone = (): boolean => /iPhone|iPod/.test(navigator.userAgent) && isInstalled()

/** Is a field in use that an on-screen keyboard belongs to? */
const isWriting = (): boolean =>
  !!document.activeElement?.matches(
    'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"], [type="file"], [type="color"])',
  )

/** Scrolls to the field, or in a long text to the place where you write. */
function showField(): void {
  const field = document.activeElement as HTMLElement | null
  const caret = field?.isContentEditable ? window.getSelection()?.anchorNode : null
  const at = caret && caret.nodeType !== Node.ELEMENT_NODE ? caret.parentElement : caret
  ;((at as Element | null) ?? field)?.scrollIntoView({ block: 'nearest' })
}

/**
 * Keeps the message field above the on-screen keyboard. Safari lays the keyboard over the page
 * instead of making the page smaller; there the app takes the height that is still visible, and
 * leaves no room for the home bar, which is under the keyboard then. --keyboard-height stays after
 * the keyboard has gone, for the panel that takes its place (thread-parts/AddPanel.tsx).
 * --under-keyboard is the part of the page that the keyboard lies over. The keyboard of iOS 26 has
 * round corners and lets the page through, so the background of a chat goes on there.
 *
 * Opened from the home screen an iPhone can make the page smaller too, with the room for the home
 * bar still in it, and leave it that small after the keyboard has gone, 100dvh as well. So the app
 * remembers how tall the page was without a keyboard.
 *
 * There iOS 26 also sometimes leaves its bar with the arrows and the check mark out of what it
 * tells, and that bar then lies over the message field. So the app remembers how high the keyboard
 * is with the bar, and takes that when exactly the bar is missing.
 */
export function followKeyboard(): () => void {
  const view = window.visualViewport
  if (!view) return () => undefined
  const { style, dataset } = document.documentElement
  const iPhone = onIPhone()
  let shown = 0 // the height that the field was last scrolled into
  const tallest = new Map<number, number>() // by width: upright and on its side
  let again: ReturnType<typeof setTimeout> | undefined
  const keyboards = iPhone ? readKeyboards() : {}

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
  /** Only for a height that stayed: while the keyboard moves, iOS tells others too. */
  const learn = (height: number): void => {
    const known = keyboards[window.innerWidth]
    const now = Date.now()
    // Not seen for a week: another keyboard, or an iOS without the bar.
    if (known && height < known.height && now - known.at < FORGET_MS) return
    if (known && height === known.height && now - known.at < FORGET_MS / 7) return
    keyboards[window.innerWidth] = { height, at: now }
    saveKeyboards(keyboards)
  }
  const withBar = (height: number): number => {
    const known = keyboards[window.innerWidth]?.height ?? 0
    const missing = known - height
    return missing >= BAR.min && missing <= BAR.max ? known : height
  }
  const reset = (): void => {
    style.removeProperty('--app-height')
    style.removeProperty('--safe-bottom')
    style.removeProperty('--under-keyboard')
    delete dataset.keyboard
    shown = 0
  }
  const fit = (): void => {
    clearTimeout(again)
    // Zoomed in with two fingers the visible part is smaller too, but nothing covers the page.
    if (view.scale >= 1.05) return reset()
    const full = fullHeight()
    if (full - view.height <= KEYBOARD) return reset()
    const told = Math.round(full - view.height)
    if (iPhone) {
      const { innerWidth: width } = window
      // iOS does not always tell that it closed.
      again = setTimeout(() => {
        const stayed =
          width === window.innerWidth && told === Math.round(fullHeight() - view.height)
        if (stayed && view.scale < 1.05 && isWriting()) learn(told)
        fit()
      }, LOOK_AGAIN_MS)
    }
    if (iPhone && !isWriting()) {
      reset()
      style.setProperty('--app-height', `${full}px`)
    } else {
      const covered = withBar(told)
      const visible = Math.round(full - covered)
      style.setProperty('--app-height', `${visible}px`)
      style.setProperty('--safe-bottom', '0px')
      style.setProperty('--keyboard-height', `${covered}px`)
      // Nothing where the browser made the page smaller: going on there would let the page scroll.
      const page = iPhone ? full : window.innerHeight
      style.setProperty('--under-keyboard', `${Math.max(0, Math.round(page - visible))}px`)
      dataset.keyboard = ''
      // The field can be further down in a dialog or a mail than what is left of it.
      if (shown !== visible && isWriting()) showField()
      shown = visible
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
