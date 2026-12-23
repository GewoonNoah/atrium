import { Fragment, createElement, isValidElement, type ReactNode } from 'react'
import de from '@/locales/de.json'
import nl from '@/locales/nl.json'

/**
 * Texts are written in English where they are used; the build (app/i18n) turns the ones in the
 * dictionary into calls of `t` and `tx`. A text without a translation shows in English.
 */
export type UiLanguage = 'system' | 'en' | 'nl' | 'de'

const DICTIONARIES: { nl: Record<string, string>; de: Record<string, string> } = { nl, de }

function choose(): 'en' | 'nl' | 'de' {
  let wanted: unknown = 'system'
  try {
    wanted = (JSON.parse(localStorage.getItem('atrium.prefs') ?? '{}') as { uiLanguage?: unknown })
      .uiLanguage
  } catch {
    // Damaged or no storage: follow the system.
  }
  if (wanted === 'en' || wanted === 'nl' || wanted === 'de') return wanted
  // Outside a window (tests) it is always English, whatever the computer speaks.
  const system = typeof window === 'undefined' ? '' : (window.navigator?.language ?? '')
  return /^nl\b/i.test(system) ? 'nl' : /^de\b/i.test(system) ? 'de' : 'en'
}

/** Fixed while the window lives: texts in constants are read once, so a change reloads the window. */
export const uiLanguage = choose()
const dictionary = uiLanguage === 'en' ? null : new Map(Object.entries(DICTIONARIES[uiLanguage]))
if (dictionary && globalThis.document?.documentElement) document.documentElement.lang = uiLanguage

/** For what only knows Dutch and English, such as hands-free: the own language, or English. */
export const voiceLanguage: 'en' | 'nl' = uiLanguage === 'nl' ? 'nl' : 'en'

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
  'This file is old. Your phone is asked to send it again.',
  'This file could not be fetched. Open it on your phone.',
  'This file is no longer on your phone.',
  'This message could not be read. Open it on your phone.',
  'Atrium cannot show this kind of message yet. Open it on your phone.',
  'You received a one-time code. You can only see it on your phone.',
])

/** A preview line: only what the core wrote is translated, never the words of a person. */
export const tcore = (text: string): string => (CORE_TEXTS.has(text) ? td(text) : text)
