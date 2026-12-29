import type { ThemeMode } from '@shared/ipc'
import { isIconColor } from '@/lib/appIcon'
import { resolveScheme } from '@/lib/appearance'
import { hasColors, schemeOf, type OwnColor } from '@/lib/ownColors'
import { accentHex, INFARIS_ACCENT, OWN_FILLS, ZINC_ACCENT } from '@/lib/palette'
import { defaultPrefs, savePrefs, type Prefs } from '@/lib/prefs'
import { useStore } from '@/store'
import { LOOK_KEYS } from './lookCode'

/** One tile in the theme picker. */
export type ThemeChoice =
  | 'system'
  | 'light'
  | 'warm'
  | 'dark'
  | 'dim'
  | 'black'
  | 'infaris'
  | 'infaris-light'
  | 'zinc'
  | 'zinc-light'

export const THEME_CHOICES: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'warm', label: 'Warm' },
  { id: 'dark', label: 'Dark' },
  { id: 'dim', label: 'Dim' },
  { id: 'black', label: 'Black' },
  { id: 'infaris', label: 'Infaris' },
  { id: 'infaris-light', label: 'Infaris light' },
  { id: 'zinc', label: 'Zinc' },
  { id: 'zinc-light', label: 'Zinc light' },
]

/** Changes several settings at once, in one store update (so the look changes in one frame). */
export function updatePrefs(patch: Partial<Prefs>): void {
  const prefs = { ...useStore.getState().prefs, ...patch }
  useStore.setState({ prefs })
  savePrefs(prefs)
}

export function currentChoice(prefs: Prefs): ThemeChoice {
  if (prefs.theme === 'system') return 'system'
  if (prefs.theme === 'light') {
    if (prefs.lightVariant === 'infaris') return 'infaris-light'
    if (prefs.lightVariant === 'zinc') return 'zinc-light'
    return prefs.lightVariant === 'warm' ? 'warm' : 'light'
  }
  return prefs.darkVariant === 'default' ? 'dark' : prefs.darkVariant
}

/** Infaris is a whole look: both schemes, the red accent and straight corners. */
const infaris = (theme: ThemeMode): Partial<Prefs> => ({
  theme,
  lightVariant: 'infaris',
  darkVariant: 'infaris',
  accent: INFARIS_ACCENT,
  corners: 'square',
})

/** Zinc is a whole look too: both schemes, its blue and round corners. */
const zinc = (theme: ThemeMode): Partial<Prefs> => ({
  theme,
  lightVariant: 'zinc',
  darkVariant: 'zinc',
  accent: ZINC_ACCENT,
  corners: 'soft',
})

const PATCHES: Record<ThemeChoice, Partial<Prefs>> = {
  system: { theme: 'system' },
  light: { theme: 'light', lightVariant: 'default' },
  warm: { theme: 'light', lightVariant: 'warm' },
  dark: { theme: 'dark', darkVariant: 'default' },
  dim: { theme: 'dark', darkVariant: 'dim' },
  black: { theme: 'dark', darkVariant: 'black' },
  infaris: infaris('dark'),
  'infaris-light': infaris('light'),
  zinc: zinc('dark'),
  'zinc-light': zinc('light'),
}

export function chooseTheme(choice: ThemeChoice): void {
  const { prefs } = useStore.getState()
  let patch = PATCHES[choice]
  // Infaris and Zinc set both schemes, so either of the two names the look that is on.
  const whole = [prefs.lightVariant, prefs.darkVariant].find((v) => v in OWN_FILLS)
  if (whole && choice !== 'system' && !choice.startsWith(whole)) {
    // What came with the look goes with it, unless it was changed in the meantime.
    patch = {
      lightVariant: 'default',
      darkVariant: 'default',
      ...(prefs.accent === OWN_FILLS[whole]?.accent && { accent: defaultPrefs.accent }),
      ...(whole === 'infaris' && prefs.corners === 'square' && { corners: defaultPrefs.corners }),
      ...patch,
    }
  }
  // Another theme shows its own colours. The same one again keeps yours.
  const before = lookOfPrefs(prefs)
  const after = { ...prefs, ...patch }
  const light = after.lightVariant !== prefs.lightVariant && hasColors(prefs.lightColors)
  const dark = after.darkVariant !== prefs.darkVariant && hasColors(prefs.darkColors)
  updatePrefs({ ...patch, ...(light && { lightColors: {} }), ...(dark && { darkColors: {} }) })
  window.atrium?.setTheme(patch.theme as ThemeMode)
  if (light || dark)
    useStore.getState().showToast('Your own colours are gone with the other theme.', {
      undo: () => putBack(before),
    })
}

function putBack(look: Partial<Prefs>): void {
  updatePrefs(look)
  window.atrium?.setTheme((look.theme ?? defaultPrefs.theme) as ThemeMode)
}

/** The setting with your own colours for the theme that is on the screen now. */
export const colorsKey = (prefs: Prefs): 'lightColors' | 'darkColors' =>
  resolveScheme(prefs.theme) === 'dark' ? 'darkColors' : 'lightColors'

/** Sets one colour of the theme on the screen, or takes it away with null. */
export function chooseColor(name: OwnColor, color: string | null): void {
  const { prefs } = useStore.getState()
  const key = colorsKey(prefs)
  const colors = { ...prefs[key] }
  if (color) colors[name] = color
  else delete colors[name]
  updatePrefs({ [key]: colors })
}

/** Goes to the light or dark theme that the background you chose belongs to, and uses it there. */
export function moveBackground(): void {
  const { prefs } = useStore.getState()
  const from = colorsKey(prefs)
  const { bg, ...rest } = prefs[from]
  if (!bg) return
  const theme = schemeOf(bg)
  const to = theme === 'dark' ? 'darkColors' : 'lightColors'
  if (to === from) return
  updatePrefs({ theme, [from]: rest, [to]: { ...prefs[to], bg } })
  window.atrium?.setTheme(theme)
}

export function chooseAccent(accent: string): void {
  if (accentHex(accent)) updatePrefs({ accent })
}

export function chooseIconColor(iconColor: string): void {
  if (isIconColor(iconColor)) updatePrefs({ iconColor })
}

/** Only the settings a look code carries. */
export function lookOfPrefs(prefs: Prefs): Partial<Prefs> {
  const out: Record<string, unknown> = {}
  for (const key of LOOK_KEYS) out[key] = prefs[key]
  return out as Partial<Prefs>
}

export function resetLook(): void {
  const before = lookOfPrefs(useStore.getState().prefs)
  updatePrefs(lookOfPrefs(defaultPrefs))
  window.atrium?.setTheme(defaultPrefs.theme)
  useStore.getState().showToast('Appearance is back to the default.', {
    undo: () => putBack(before),
  })
}
