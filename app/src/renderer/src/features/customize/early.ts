import { applyAppearance } from '@/lib/appearance'
import { loadPrefs } from '@/lib/prefs'

// Imported first by start.tsx: the look is on the page before the store or React exist, so
// nothing flashes. Reading the stored settings here is cheap and has no side effects.
applyAppearance(loadPrefs())
