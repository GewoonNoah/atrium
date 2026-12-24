import type { Account, Network } from '@/api/types'
import { movedTo } from './moved'
import { joinNames, networkInfo } from './networks'
import { td } from './i18n'
import { formatQuiet } from './time'

export type HealthLevel = 'ok' | 'syncing' | 'warn'

export interface HealthLine {
  accountId: string
  level: HealthLevel
  text: string
  /** The text is a sentence that says what is wrong, not a short state. */
  reason: boolean
  /** Offers a Reconnect action. */
  reconnect: boolean
  /** The accounts work in the Atrium with this name now, so there is nothing to sign in to here. */
  place?: string
}

export function accountLevel(account: Account): HealthLevel {
  switch (account.state) {
    case 'connected':
      return 'ok'
    case 'connecting':
    case 'backfilling':
      return 'syncing'
    default:
      return 'warn'
  }
}

export function accountStatusText(account: Account, networkName: string, now: number): string {
  switch (account.state) {
    case 'connected':
      return 'Connected'
    case 'connecting':
      return 'Connecting'
    case 'backfilling':
      return 'Syncing history'
    case 'transient_disconnect':
      return account.last_event_at
        ? `${networkName} quiet for ${formatQuiet(now - account.last_event_at)}`
        : `${networkName} disconnected`
    case 'bad_credentials':
      return `${networkName} needs you to sign in again`
    case 'logged_out': {
      const place = movedTo(account)
      return place ? `${networkName} works in “${place}” now` : `${networkName} was signed out`
    }
    default:
      return account.state_message ? `${networkName} disconnected` : `${networkName} status unknown`
  }
}

/**
 * One line per account that needs attention, for the inbox footer. Accounts that moved to another
 * Atrium share a line.
 */
export function healthLines(
  accounts: Account[],
  networks: Record<string, Network>,
  now: number,
): HealthLine[] {
  const lines: HealthLine[] = accounts
    .filter((a) => accountLevel(a) !== 'ok' && !movedTo(a))
    .map((a) => {
      const name = networkInfo(networks, a.network).name
      const level = accountLevel(a)
      const reason = a.state === 'unknown' ? a.state_message : undefined
      return {
        accountId: a.id,
        level,
        text:
          level === 'syncing'
            ? `${name}: ${accountStatusText(a, name, now).toLowerCase()}…`
            : reason
              ? td(reason)
              : accountStatusText(a, name, now),
        reason: Boolean(reason),
        reconnect: level === 'warn',
      }
    })
  for (const place of new Set(accounts.flatMap((a) => movedTo(a) ?? []))) {
    const moved = accounts.filter((a) => movedTo(a) === place)
    const names = [...new Set(moved.map((a) => networkInfo(networks, a.network).name))]
    lines.push({
      accountId: moved[0]!.id,
      level: 'warn',
      text: `Now in “${place}”: ${joinNames(names)}`,
      reason: true,
      reconnect: false,
      place,
    })
  }
  return lines
}
