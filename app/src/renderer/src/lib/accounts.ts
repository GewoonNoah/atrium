import type { Account, Chat } from '@/api/types'

/** How an account is named where it has to be told apart from another one: its own name first. */
export function accountLabel(account: Account): string {
  return account.custom_name || account.handle || account.display_name
}

type Accounts = Record<string, Account>

const NONE: ReadonlySet<string> = new Set()
const rankCache = new WeakMap<Accounts, ReadonlyMap<string, number>>()

/** For each account how many of the same network were added before it; empty when none share one. */
function accountRanks(accounts: Accounts): ReadonlyMap<string, number> {
  const known = rankCache.get(accounts)
  if (known) return known
  const sorted = Object.values(accounts).sort(
    (a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || a.id.localeCompare(b.id),
  )
  const perNetwork = new Map<string, number>()
  const ranks = new Map<string, number>()
  for (const a of sorted) {
    const rank = perNetwork.get(a.network) ?? 0
    ranks.set(a.id, rank)
    perNetwork.set(a.network, rank + 1)
  }
  if (perNetwork.size === sorted.length) ranks.clear()
  rankCache.set(accounts, ranks)
  return ranks
}

/**
 * The direct chats that stay out of the merged conversation of their person. One person written to
 * from two accounts of one network stays two conversations: the chat of the account that was added
 * first merges with the other networks, the others stand on their own. A person you only know on
 * your second account of a network merges like anyone else. Needs all chats, not a part of them.
 */
export function apartChats(chats: readonly Chat[], accounts?: Accounts): ReadonlySet<string> {
  const ranks = accounts ? accountRanks(accounts) : undefined
  if (!ranks?.size) return NONE
  const person = (c: Chat): string => `${c.contact_id} ${c.network}`
  const rank = (c: Chat): number => ranks.get(c.account_id) ?? 0
  const direct = chats.filter((c) => c.kind === 'dm' && c.contact_id)
  const first = new Map<string, number>()
  for (const c of direct) {
    const known = first.get(person(c))
    if (known === undefined || rank(c) < known) first.set(person(c), rank(c))
  }
  const apart = new Set<string>()
  for (const c of direct) if (rank(c) > (first.get(person(c)) ?? 0)) apart.add(c.id)
  return apart.size > 0 ? apart : NONE
}

/** The group a direct chat merges into: its contact, and for one that stays apart also its account. */
export function contactGroup(chat: Chat, apart: ReadonlySet<string>): string | undefined {
  if (chat.kind !== 'dm' || !chat.contact_id) return undefined
  return apart.has(chat.id) ? `${chat.contact_id}@${chat.account_id}` : chat.contact_id
}

/** Whether the user has more than one account on the network of this account. */
export function sharesNetwork(accounts: Accounts, account: Account | undefined): boolean {
  if (!account) return false
  let n = 0
  for (const a of Object.values(accounts)) if (a.network === account.network) n += 1
  return n > 1
}

/**
 * The name of the way a chat goes: the network, and the account as well when the user has more
 * than one account there, as in "WhatsApp · Work".
 */
export function viaName(accounts: Accounts, accountId: string, networkName: string): string {
  const account = accounts[accountId]
  return account && sharesNetwork(accounts, account)
    ? `${networkName} · ${accountLabel(account)}`
    : networkName
}

// Colours that tell the accounts of one network apart; dark enough for white text (as the avatar
// colours they are taken from). The first account of a network gets the first one, and so on.
const ACCOUNT_COLORS = ['#1F7F74', '#C2543A', '#3A6E9E', '#8A6D0B', '#6D597A', '#A5566B']

export interface AccountMark {
  label: string
  color: string
}

/**
 * How to show which account a chat is on: its name and a colour of its own. Null when the user
 * has only one account on that network, so there is nothing to tell apart.
 */
export function accountMark(accounts: Accounts, accountId: string): AccountMark | null {
  const account = accounts[accountId]
  if (!account || !sharesNetwork(accounts, account)) return null
  const same = Object.values(accounts)
    .filter((a) => a.network === account.network)
    .sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || a.id.localeCompare(b.id))
  const index = same.findIndex((a) => a.id === accountId)
  return {
    label: accountLabel(account),
    color: ACCOUNT_COLORS[index % ACCOUNT_COLORS.length] as string,
  }
}
