import { ApiError } from '@/api/client'
import { defaultPrefs, type ChatPrefs, type Draft, type Prefs, type Snippet } from '@/lib/prefs'

/**
 * The settings document is one flat map from a key to a JSON value. The core syncs
 * it key by key, so two computers can change different keys at the same time.
 *
 *   pref:<name>      a general setting
 *   snippet:<id>     one snippet
 *   chatpref:<chat>  choices for one conversation
 *   draft:<chat>     the unsent text of one conversation
 *   hidden:<account> an account that stays out of All chats
 *
 * <chat> is the name a conversation has on every computer (see /v1/sync/chat-keys),
 * never the local id.
 */
export type Doc = Record<string, unknown>
/** A change set: a value, or null for "gone". */
export type Changes = Record<string, unknown | null>

export interface Mirrored {
  prefs: Prefs
  drafts: Record<string, Draft>
}

/** Settings that belong to this computer or screen. They only travel when the person asks. */
export const DEVICE_PREFS: ReadonlySet<string> = new Set([
  'textSize',
  'compact',
  'panelOpen',
  'inboxWidth',
  'panelSide',
  'viewerDetails',
  'viewerDetailsMore',
  'hotkeys',
  'quietUntil',
  'privacyScreen',
])

/** Handled by their own keys, not as plain preferences. */
const OWN_KEYS: ReadonlySet<string> = new Set(['chats', 'snippets', 'hiddenAccounts'])

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/**
 * Settings that never travel: an address says where requests go, so a hostile
 * document must not be able to set it, and it may carry a login or a key. In the
 * cloud it is kept with the key (lib/cloudKeys.ts). The same goes for who gives
 * the AI help, which differs for each computer anyway, and for sending chats
 * there without a click.
 */
export const NEVER_SYNCED: ReadonlySet<string> = new Set([
  'aiUrl',
  'aiProvider',
  'aiLocalUrl',
  'aiLocalModel',
  'claudeModel',
  'claudeFolder',
  'completeMessages',
])

/** What a value may look like after it came from another computer. */
function plausible(name: string, value: unknown): boolean {
  if (typeof value === 'string') {
    if (value.length > 2000) return false
    if (name === 'accent' || name === 'iconColor')
      return /^(#[0-9a-fA-F]{6}|[a-z][a-z0-9-]{0,30})$/.test(value)
  }
  // The other lists have keys of their own. What is in these is checked again where it is used.
  if (Array.isArray(value)) {
    return value.length <= 20 && value.every((v) => typeof v === 'string' && v.length <= 40)
  }
  if (
    name === 'hotkeys' ||
    name === 'lightColors' ||
    name === 'darkColors' ||
    name === 'calendarColors' ||
    name === 'calendarMerged'
  ) {
    return (
      typeof value === 'object' &&
      value !== null &&
      Object.values(value).every((v) => typeof v === 'string' && v.length <= 80)
    )
  }
  return true
}

export interface Names {
  /** Local conversation key to its name on every computer, or null when unknown. */
  stable: (localKey: string) => string | null
  /** The reverse. */
  local: (stableKey: string) => string | null
}

/** What this computer would put in the document right now. */
export function desiredDoc(state: Mirrored, deviceSettings: boolean, names: Names): Doc {
  const doc: Doc = {}
  for (const name of Object.keys(defaultPrefs) as (keyof Prefs)[]) {
    if (OWN_KEYS.has(name) || NEVER_SYNCED.has(name) || (!deviceSettings && DEVICE_PREFS.has(name)))
      continue
    const value = state.prefs[name]
    if (same(value, defaultPrefs[name])) continue
    doc[`pref:${name}`] = value
  }
  state.prefs.snippets.forEach((s, pos) => {
    doc[`snippet:${s.id}`] = { name: s.name, text: s.text, pos }
  })
  // Devices that show the chats of the same Atrium have the same accounts. An id of another one
  // means nothing there, and does no harm.
  for (const id of state.prefs.hiddenAccounts) doc[`hidden:${id}`] = true
  for (const [key, value] of Object.entries(state.prefs.chats)) {
    const stable = names.stable(key)
    if (stable && Object.keys(value).length > 0) doc[`chatpref:${stable}`] = value
  }
  for (const [key, draft] of Object.entries(state.drafts)) {
    const stable = names.stable(key)
    if (stable && draft.text.trim()) doc[`draft:${stable}`] = { text: draft.text, at: draft.at }
  }
  return doc
}

/** Keys whose value differs, with null for the ones that are gone. */
export function diffDoc(before: Doc, after: Doc): Changes {
  const out: Changes = {}
  for (const [key, value] of Object.entries(after)) {
    if (!same(before[key], value)) out[key] = value
  }
  for (const key of Object.keys(before)) if (!(key in after)) out[key] = null
  return out
}

/**
 * Saves changes. The core refuses all of them for one key that it does not know, as an older one in
 * the cloud does: then each goes alone, so a new setting never holds up the others.
 */
export async function putKnown(
  changes: Changes,
  put: (changes: Changes) => Promise<void>,
  refused: Set<string>,
): Promise<void> {
  const isRefusal = (e: unknown): boolean => e instanceof ApiError && e.status === 400
  try {
    return await put(changes)
  } catch (e) {
    if (!isRefusal(e)) throw e
  }
  for (const [key, value] of Object.entries(changes)) {
    try {
      await put({ [key]: value })
    } catch (e) {
      if (!isRefusal(e)) throw e
      refused.add(key)
    }
  }
}

export interface Reconciled {
  /** What to take over from the document. */
  apply: Changes
  /** What this computer has that the document lacks. */
  push: Changes
}

/**
 * First look at a document after start-up. The document wins where both have a
 * value. A key that is only here is new (push it) unless it was in the document the
 * last time, which means another computer removed it.
 */
export function reconcile(doc: Doc, local: Doc, known: ReadonlySet<string>): Reconciled {
  const apply: Changes = {}
  const push: Changes = {}
  for (const [key, value] of Object.entries(doc)) {
    if (!same(local[key], value)) apply[key] = value
  }
  for (const [key, value] of Object.entries(local)) {
    if (key in doc) continue
    if (known.has(key)) apply[key] = null
    else push[key] = value
  }
  return { apply, push }
}

/**
 * What the document holds, as far as it is for this app. A key that was not taken over, such as a
 * setting of a newer Atrium, stays out: it would look like one that was removed here.
 */
export function mirrored(before: Doc, changes: Changes, applied: Applied): Doc {
  const out = { ...before }
  for (const [key, value] of Object.entries(changes)) {
    if (key in applied.waiting) continue
    if (value === null || !applied.done.includes(key)) delete out[key]
    else out[key] = value
  }
  return out
}

export interface ApplyContext extends Names {
  /** True while the person is typing in that conversation. */
  typing: (localKey: string) => boolean
}

export interface Applied {
  state: Mirrored
  changed: boolean
  /** Keys that were applied, and keys to try again later. */
  done: string[]
  waiting: Changes
}

/** Applies changes from another computer to prefs and drafts. */
export function applyChanges(
  state: Mirrored,
  changes: Changes,
  deviceSettings: boolean,
  ctx: ApplyContext,
): Applied {
  let prefs = state.prefs
  let drafts = state.drafts
  let changed = false
  const done: string[] = []
  const waiting: Changes = {}
  const setPref = (name: string, value: unknown): void => {
    prefs = { ...prefs, [name]: value }
    changed = true
  }

  for (const [key, value] of Object.entries(changes)) {
    const at = key.indexOf(':')
    const kind = key.slice(0, at)
    const rest = key.slice(at + 1)
    if (kind === 'pref') {
      if (!(rest in defaultPrefs) || OWN_KEYS.has(rest) || NEVER_SYNCED.has(rest)) continue
      if (!deviceSettings && DEVICE_PREFS.has(rest)) continue
      const fallback = (defaultPrefs as unknown as Record<string, unknown>)[rest]
      const next = value === null ? fallback : value
      if (typeof next !== typeof fallback || Array.isArray(next) !== Array.isArray(fallback))
        continue
      if (!plausible(rest, next)) continue
      if (!same((prefs as unknown as Record<string, unknown>)[rest], next)) setPref(rest, next)
      done.push(key)
    } else if (kind === 'snippet') {
      const without = prefs.snippets.filter((s) => s.id !== rest)
      const v = value as { name?: unknown; text?: unknown; pos?: unknown } | null
      if (v === null) {
        if (without.length !== prefs.snippets.length) setPref('snippets', without)
      } else if (typeof v?.name === 'string' && typeof v.text === 'string') {
        const snippet: Snippet = { id: rest, name: v.name, text: v.text }
        const pos =
          typeof v.pos === 'number' ? Math.min(Math.max(v.pos, 0), without.length) : without.length
        const next = [...without.slice(0, pos), snippet, ...without.slice(pos)]
        if (!same(next, prefs.snippets)) setPref('snippets', next)
      }
      done.push(key)
    } else if (kind === 'hidden') {
      const without = prefs.hiddenAccounts.filter((id) => id !== rest)
      const next = value === true ? [...without, rest] : without
      if (next.length !== prefs.hiddenAccounts.length) setPref('hiddenAccounts', next)
      done.push(key)
    } else if (kind === 'chatpref' || kind === 'draft') {
      const localKey = ctx.local(rest)
      if (!localKey) {
        waiting[key] = value // the conversation is not on this computer yet
        continue
      }
      if (kind === 'chatpref') {
        const chats = { ...prefs.chats }
        if (value === null || typeof value !== 'object') delete chats[localKey]
        else chats[localKey] = value as ChatPrefs
        if (!same(chats, prefs.chats)) setPref('chats', chats)
        done.push(key)
        continue
      }
      const mine = drafts[localKey]
      const v = value as { text?: unknown; at?: unknown } | null
      if (v === null) {
        if (!mine) {
          done.push(key)
        } else if (ctx.typing(localKey)) {
          waiting[key] = value // never pull text out from under the cursor
        } else {
          drafts = { ...drafts }
          delete drafts[localKey]
          changed = true
          done.push(key)
        }
        continue
      }
      if (typeof v?.text !== 'string' || typeof v.at !== 'number') continue
      if (mine && mine.at >= v.at) {
        done.push(key) // what is here is newer
      } else if (ctx.typing(localKey)) {
        waiting[key] = value
      } else {
        drafts = { ...drafts, [localKey]: { text: v.text, at: v.at } }
        changed = true
        done.push(key)
      }
    }
  }
  return { state: { prefs, drafts }, changed, done, waiting }
}
