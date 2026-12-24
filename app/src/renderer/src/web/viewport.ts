const isWriting = (): boolean =>
  document.activeElement?.matches('input, textarea, [contenteditable]') ?? false

/**
 * Keeps the message field above the on-screen keyboard. Safari lays the keyboard over the page
 * instead of making the page smaller; there the app takes the height that is still visible, and
 * leaves no room for the home bar, which is under the keyboard then. Opened from the home screen
 * an iPhone does make the page smaller, but keeps the room for the home bar.
 */
export function followKeyboard(): () => void {
  const view = window.visualViewport
  if (!view) return () => undefined
  const { style, dataset } = document.documentElement
  // The page without a keyboard: the tallest it was at this width, so turning the phone starts anew.
  let width = window.innerWidth
  let tallest = window.innerHeight
  const reset = (): void => {
    style.removeProperty('--app-height')
    style.removeProperty('--safe-bottom')
    delete dataset.keyboard
  }
  const fit = (): void => {
    tallest =
      width === window.innerWidth ? Math.max(tallest, window.innerHeight) : window.innerHeight
    width = window.innerWidth
    const full = isWriting() ? tallest : window.innerHeight
    // Zoomed in with two fingers the visible part is smaller too, but nothing covers the page.
    const covered = view.scale < 1.05 && full - view.height > 80
    if (covered) {
      style.setProperty('--app-height', `${Math.round(view.height)}px`)
      style.setProperty('--safe-bottom', '0px')
      dataset.keyboard = ''
      window.scrollTo(0, 0)
    } else reset()
  }
  view.addEventListener('resize', fit)
  view.addEventListener('scroll', fit)
  fit()
  return () => {
    view.removeEventListener('resize', fit)
    view.removeEventListener('scroll', fit)
    reset()
  }
}
