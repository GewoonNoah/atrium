import '@/web/early'
import { Fragment, createElement, isValidElement, type ReactNode } from 'react'
import { LANGUAGES, isLanguage, languageOf, type Language } from '@shared/languages'

/**
 * Texts are written in English where they are used; the build (app/i18n) turns the ones in the
 * dictionaries into calls of `t` and `tx`. A text without a translation shows in English.
 */
export type UiLanguage = 'system' | Language

/** Before version 4 "system" was the default and stored as if chosen; now the default is English. */
export function storedLanguage(value: unknown, version: number): UiLanguage {
  if (value === 'system') return version < 4 ? 'en' : 'system'
  return isLanguage(value) ? value : 'en'
}

function choose(): Language {
  try {
    const stored = JSON.parse(localStorage.getItem('atrium.prefs') ?? '{}') as {
      uiLanguage?: unknown
      defaultsVersion?: number
    }
    const wanted = storedLanguage(stored.uiLanguage, stored.defaultsVersion ?? 1)
    return wanted === 'system' ? languageOf(globalThis.navigator?.language ?? '') : wanted
  } catch {
    return 'en' // Damaged or no storage.
  }
}

/** Fixed while the window lives: texts in constants are read once, so a change reloads the window. */
export const uiLanguage = choose()
/** How dates and numbers are written, whatever the computer does. */
export const dateLocale = LANGUAGES[uiLanguage].dates
/** Hands-free only knows Dutch and English. */
export const voiceLanguage = uiLanguage === 'nl' ? 'nl' : 'en'

type Dictionary = Record<string, string>
const load: Record<Exclude<Language, 'en'>, () => Promise<{ default: Dictionary }>> = {
  nl: () => import('@/locales/nl.json'),
  de: () => import('@/locales/de.json'),
  fr: () => import('@/locales/fr.json'),
  es: () => import('@/locales/es.json'),
}
let dictionary: Map<string, string> | null = null

/** Reads the dictionary. The rest of the app only loads after this, see main.tsx. */
export async function loadLanguage(): Promise<void> {
  if (uiLanguage === 'en') return
  try {
    dictionary = new Map(Object.entries((await load[uiLanguage]()).default))
    if (globalThis.document?.documentElement) document.documentElement.lang = uiLanguage
  } catch (error) {
    // For example without a connection in the browser: English is better than no app.
    console.error('The translation could not be loaded', error)
  }
}

const fill = (text: string, args: readonly unknown[]): string =>
  args.length === 0
    ? text
    : text.replace(/\{(\d+)\}/g, (_, n: string) => {
        const v = args[Number(n)]
        return v === undefined || v === null || v === false ? '' : String(v)
      })

export function t(key: string, ...args: unknown[]): string {
  return fill(dictionary?.get(key) ?? key, args)
}

/** Like `t` for a sentence in JSX, where a part can be an element instead of text. */
export function tx(key: string, ...args: ReactNode[]): ReactNode {
  const isElement = (a: ReactNode): boolean => isValidElement(a) || Array.isArray(a)
  if (!args.some(isElement)) return t(key, ...args)
  return (dictionary?.get(key) ?? key)
    .split(/(\{\d+\})/)
    .map((part, i) =>
      createElement(
        Fragment,
        { key: i },
        /^\{\d+\}$/.test(part) ? args[Number(part.slice(1, -1))] : part,
      ),
    )
}

let patterns: { test: RegExp; to: string }[] | null = null

/** For a text that comes from the core or a network at run time: the same text, or one with a name in it. */
export function td(text: string): string {
  if (!dictionary || !text) return text
  const exact = dictionary.get(text)
  if (exact !== undefined) return exact
  patterns ??= [...dictionary]
    .filter(([k]) => /\{\d\}/.test(k) && k.replace(/\{\d\}/g, '').length > 12)
    .map(([k, to]) => ({
      test: new RegExp(
        `^${k
          .split(/\{\d\}/)
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('(.+?)')}$`,
      ),
      to,
    }))
  for (const p of patterns) {
    const m = p.test.exec(text)
    if (m) return fill(p.to, m.slice(1))
  }
  return text
}

/**
 * What the core writes for a message without words of its own. Other text is a person's.
 * It lives in this file because the build leaves the texts here as they are.
 */
const CORE_TEXTS = new Set([
  ...['Photo', 'Video', 'Voice message', 'Sticker', 'Attachment', 'Message deleted'],
  'View-once message',
  ...['Voice call', 'Video call', 'Group call', 'Missed call', 'Missed video call'],
  ...['Incoming call', 'Incoming video call'],
  'This file is old. Your phone is asked to send it again.',
  'This file could not be fetched. Open it on your phone.',
  'This file is no longer on your phone.',
  'This message could not be read. Open it on your phone.',
  'Atrium cannot show this kind of message yet. Open it on your phone.',
  'You received a one-time code. You can only see it on your phone.',
])

/** A preview line: only what the core wrote is translated, never the words of a person. */
export const tcore = (text: string): string => (CORE_TEXTS.has(text) ? td(text) : text)
