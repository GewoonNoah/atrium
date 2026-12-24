import type { Account } from '@/api/types'

/** Written by the core at accounts that moved (core/internal/move/sender.go, finish). */
const MOVED = /^This account works in “(.+)” now\. /

/** The name of the Atrium where this account works now, when it moved away from the one on the screen. */
export function movedTo(account: Account | undefined): string | undefined {
  if (account?.state !== 'logged_out') return undefined
  return MOVED.exec(account.state_message ?? '')?.[1]
}

/** The same, when every account went to one place: nothing works here any more. */
export function allMovedTo(accounts: Account[]): string | undefined {
  const place = movedTo(accounts[0])
  return place && accounts.every((a) => movedTo(a) === place) ? place : undefined
}

/** The one Atrium with that name. With two of them the person has to choose. */
export function findPlace<T extends { name: string }>(list: readonly T[], name: string): T | null {
  const found = list.filter((p) => p.name === name)
  return found.length === 1 ? found[0]! : null
}
