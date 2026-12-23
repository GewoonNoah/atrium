import { app } from 'electron'
import de from '../renderer/src/locales/de.json'
import nl from '../renderer/src/locales/nl.json'
import type { AppLanguage } from '../shared/ipc'

/** The few texts the main process shows itself: the tray, the Mac menu and native dialogs. */
const dictionaries: Record<AppLanguage, Record<string, string>> = { en: {}, nl, de }
let current: AppLanguage | null = null
const listeners: (() => void)[] = []

/** The window says which language it shows; until then it is the one of the computer. */
export function setLanguage(language: AppLanguage): void {
  const before = own()
  current = language
  if (before !== language) for (const listener of listeners) listener()
}

export const onLanguage = (listener: () => void): void => void listeners.push(listener)

function own(): AppLanguage {
  const system = app.getLocale().toLowerCase().split('-')[0]
  current ??= system === 'nl' || system === 'de' ? system : 'en'
  return current
}

export const locale = (): string | undefined => (own() === 'en' ? undefined : own())

/** Errors are not translated here: the window does that where it shows them. */
export function mt(text: string, ...args: string[]): string {
  const found = dictionaries[own()][text] ?? text
  return found.replace(/\{(\d)\}/g, (_, n: string) => args[Number(n)] ?? '')
}
