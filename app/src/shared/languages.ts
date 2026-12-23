/** The languages of the interface, each by its own name. English is in the code itself. */
export const LANGUAGES = {
  en: { name: 'English', dates: 'en-GB' },
  nl: { name: 'Nederlands', dates: 'nl-NL' },
  de: { name: 'Deutsch', dates: 'de-DE' },
  fr: { name: 'Français', dates: 'fr-FR' },
  es: { name: 'Español', dates: 'es-ES' },
} as const

export type Language = keyof typeof LANGUAGES
export const languages = Object.keys(LANGUAGES) as Language[]

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && Object.hasOwn(LANGUAGES, value)

/** The language of a locale such as "de-AT"; English when Atrium does not speak it. */
export function languageOf(locale: string): Language {
  const code = locale.toLowerCase().split(/[-_]/)[0]
  return isLanguage(code) ? code : 'en'
}
