import { known } from './quick'

/** The pages that can be in the bar at the bottom of a phone. The rest is under More. */
export const PHONE_TABS = [
  'chats',
  'mail',
  'communities',
  'status',
  'today',
  'calendar',
  'calls',
  'channels',
  'files',
  'archived',
  'stats',
  'settings',
] as const
export type PhoneTab = (typeof PHONE_TABS)[number]

/** Beside More, which is always the last one. With more of them the names no longer fit. */
export const MAX_PHONE_TABS = 4

/** What the bar has when nobody chose: the first of these that there is something in. */
const BY_ITSELF: readonly PhoneTab[] = ['chats', 'mail', 'communities', 'status', 'today', 'calls']

/** The pages in the bar, in their order. The chats are always there: they are the way back. */
export function phoneTabs(chosen: readonly unknown[], empty: ReadonlySet<PhoneTab>): PhoneTab[] {
  const own = known(chosen, PHONE_TABS)
  if (own.length === 0) return BY_ITSELF.filter((id) => !empty.has(id)).slice(0, MAX_PHONE_TABS)
  if (own.slice(0, MAX_PHONE_TABS).includes('chats')) return own.slice(0, MAX_PHONE_TABS)
  return ['chats', ...own.filter((id) => id !== 'chats').slice(0, MAX_PHONE_TABS - 1)]
}

/** One place to the left (-1) or to the right (1). */
export function moved<T>(list: readonly T[], item: T, by: -1 | 1): T[] {
  const at = list.indexOf(item)
  const to = at + by
  if (at < 0 || to < 0 || to >= list.length) return [...list]
  const out = list.filter((v) => v !== item)
  out.splice(to, 0, item)
  return out
}
