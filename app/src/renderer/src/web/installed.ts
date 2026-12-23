/** True when Atrium was opened from its icon on the home screen, without the bars of a browser. */
export const isInstalled = (): boolean =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as { standalone?: boolean }).standalone === true

/** Gives the bar of the phone above Atrium the colour of the page, also when the look changes. */
export function followTheme(): () => void {
  const root = document.documentElement
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.append(meta)
  }
  const bar = meta
  const paint = (): void => {
    bar.content = getComputedStyle(root).getPropertyValue('--bg').trim()
  }
  const watch = new MutationObserver(paint)
  watch.observe(root, { attributes: true, attributeFilter: ['data-theme', 'data-variant'] })
  paint()
  return () => watch.disconnect()
}
