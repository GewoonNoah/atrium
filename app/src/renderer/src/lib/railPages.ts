import type { PhoneTab } from './phoneTabs'
import { known } from './quick'

/** The pages that can be in the side bar. The rest is under More; Settings is always at the bottom. */
export const RAIL_PAGES = [
  'chats',
  'mail',
  'today',
  'calendar',
  'status',
  'channels',
  'archived',
  'calls',
  'communities',
  'files',
  'stats',
] as const satisfies readonly PhoneTab[]
export type RailPage = (typeof RAIL_PAGES)[number]

/** What the side bar has when nobody chose, without the pages that have nothing in them. */
const BY_ITSELF: readonly RailPage[] = ['chats', 'mail', 'today', 'calendar', 'status', 'channels']

/** The pages in the side bar, in their order. The chats are always there: they are the way back. */
export function railPages(chosen: readonly unknown[], empty: ReadonlySet<PhoneTab>): RailPage[] {
  const own = known(chosen, RAIL_PAGES)
  if (own.length === 0) return BY_ITSELF.filter((id) => id === 'mail' || !empty.has(id))
  return own.includes('chats') ? own : ['chats', ...own]
}
