import { useSyncExternalStore } from 'react'

/** Where the look is (lib/appearance.ts): the theme, its variant, and colors of your own. */
const LOOK = ['data-theme', 'data-variant', 'style']
/** The page of the dark theme, when the color cannot be read as one. */
const DARK = '0f1115'

function subscribe(changed: () => void): () => void {
  const watch = new MutationObserver(changed)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: LOOK })
  return () => watch.disconnect()
}

function read(): string {
  const root = document.documentElement
  if (root.dataset.theme !== 'dark') return ''
  return pageColor(getComputedStyle(root).getPropertyValue('--bg'))
}

/** The digits of a color such as #0f1115. */
export function pageColor(bg: string): string {
  const hex = bg.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{3}$/.test(hex)) return hex.replace(/./g, '$&$&')
  return /^[0-9a-f]{6}$/.test(hex) ? hex : DARK
}

/** The color of the page in the dark theme, such as 0f1115. Empty in the light theme. */
export const useDarkPage = (): string => useSyncExternalStore(subscribe, read)
