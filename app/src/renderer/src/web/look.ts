import { STASH } from './session-keys'
import { followManifest, PICTURE } from './startScreen'

/**
 * How the page looked last time: the attributes and variables that lib/appearance.ts put on <html>.
 * look-first.ts puts them back before the first picture. The app itself is only there much later,
 * and until then a light Atrium on a dark phone was dark, and the other way around.
 */
const KEY = 'atrium.web.look'
const PREFS = 'atrium.prefs'

type Scheme = 'light' | 'dark'

interface Look {
  /** The data-* attributes. */
  data: Record<string, string>
  /** The variables on <html>. */
  style: string
  /** The colour of the page, for the bar of the phone above it. */
  bg: string
}

type Looks = Partial<Record<Scheme, Look>>

/** The attributes of the look (styles/tokens.css); the others say what somebody is doing. */
const LOOK =
  /^data-(theme|variant|density|text-size|message-style|bubble-width|corners|chat-bg|font|emoji-style|avatars|logos|logo-tone|panel-side|inbox-width)$/
/** Variables on <html> that are about this moment: the keyboard, and an address that ends with the page. */
const PASSING = [
  '--chat-photo',
  '--app-height',
  '--safe-bottom',
  '--keyboard-height',
  '--under-keyboard',
]

/** Without "Stay signed in" the settings wait in the storage of the tab (session.ts). */
function read<T>(key: string): T | null {
  try {
    const stash = JSON.parse(sessionStorage.getItem(STASH) ?? '{}') as Record<string, string>
    return JSON.parse(stash[key] ?? localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null // damaged, or no storage
  }
}

/** Before anything is on the screen. Without a look from last time only light or dark is right. */
export function showLook(): void {
  const theme = read<{ theme?: unknown }>(PREFS)?.theme
  const dark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const scheme: Scheme = theme === 'light' || theme === 'dark' ? theme : dark ? 'dark' : 'light'
  const root = document.documentElement
  const look = read<Looks>(KEY)?.[scheme]
  for (const [name, value] of Object.entries(look?.data ?? { 'data-variant': 'default' }))
    if (LOOK.test(name)) root.setAttribute(name, value)
  root.setAttribute('data-theme', scheme)
  if (look) root.style.cssText = look.style
  const meta = (name: string, content: string): void =>
    document.querySelector(`meta[name="${name}"]`)?.setAttribute('content', content)
  meta('color-scheme', scheme)
  const bg = look?.bg ?? PICTURE[scheme]
  meta('theme-color', bg)
  // Now: a browser reads the manifest once the page is there.
  followManifest(bg, scheme)
}

/** Keeps how the page looks now for the next visit. */
export function keepLook(bg: string): void {
  const root = document.documentElement
  const scheme = root.dataset.theme
  if (scheme !== 'light' && scheme !== 'dark') return
  const data = Object.fromEntries(
    [...root.attributes].filter((a) => LOOK.test(a.name)).map((a) => [a.name, a.value]),
  )
  // Your own picture behind the chats has an address that ends with this page.
  if (data['data-chat-bg'] === 'photo') data['data-chat-bg'] = 'none'
  const style = document.createElement('i').style
  style.cssText = root.style.cssText
  for (const name of PASSING) style.removeProperty(name)
  try {
    const looks: Looks = { ...read<Looks>(KEY), [scheme]: { data, style: style.cssText, bg } }
    localStorage.setItem(KEY, JSON.stringify(looks))
  } catch {
    // No room: the next visit starts with the standard look.
  }
}
