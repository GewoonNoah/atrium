import type { Account, Chat, Contact } from '@/api/types'

/** How an account is named where it has to be told apart from another one: its own name first. */
export function accountLabel(account: Account): string {
  return account.custom_name || account.handle || account.display_name
}

type Accounts = Record<string, Account>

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

export interface OtherWay {
  account: Account
  personId: string
}

/**
 * Accounts of the user that can write to this person too, but have no chat with them yet: the
 * others on each network where the person is known.
 */
export function otherWays(
  chats: readonly Chat[],
  contact: Contact | undefined,
  accounts: Accounts,
): OtherWay[] {
  if (!contact || chats.some((c) => c.kind !== 'dm')) return []
  const used = new Set(chats.map((c) => c.account_id))
  const networks = new Set(chats.map((c) => c.network))
  return Object.values(accounts).flatMap((account) => {
    if (used.has(account.id) || !networks.has(account.network) || account.state !== 'connected')
      return []
    const known = contact.identities.filter((i) => i.network === account.network)
    const person = known.find((i) => i.account_id === account.id) ?? known[0]
    return person ? [{ account, personId: person.remote_id }] : []
  })
}
