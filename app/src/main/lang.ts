import { LANGUAGES, type Language } from '../shared/languages'

type Dictionary = Record<string, string>
const load: Record<Exclude<Language, 'en'>, () => Promise<{ default: Dictionary }>> = {
  nl: () => import('../renderer/src/locales/nl.json'),
  de: () => import('../renderer/src/locales/de.json'),
  fr: () => import('../renderer/src/locales/fr.json'),
  es: () => import('../renderer/src/locales/es.json'),
}

/** The few texts the main process shows itself: the tray, the Mac menu and native dialogs. */
let current: Language = 'en'
let wanted: Language = 'en'
let dictionary: Dictionary = {}
const listeners: (() => void)[] = []

/** The window says which language it shows; until then it is English. */
export async function setLanguage(language: Language): Promise<void> {
  wanted = language
  const next = language === 'en' ? {} : (await load[language]()).default
  // Another choice may have come in while this one was read.
  if (wanted !== language || current === language) return
  current = language
  dictionary = next
  for (const listener of listeners) listener()
}

export const onLanguage = (listener: () => void): void => void listeners.push(listener)

/** How dates and numbers are written. */
export const locale = (): string => LANGUAGES[current].dates

/** Errors are not translated here: the window does that where it shows them. */
export function mt(text: string, ...args: string[]): string {
  return (dictionary[text] ?? text).replace(/\{(\d)\}/g, (_, n: string) => args[Number(n)] ?? '')
}
