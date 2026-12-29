import { useMemo } from 'react'
import type { Account, Label } from '@/api/types'
import { chatList } from '@/lib/chatList'
import { accountLabel, accountMark } from '@/lib/accounts'
import { isMuted, isSnoozed } from '@/lib/chats'
import { accountLevel, accountStatusText } from '@/lib/health'
import { networkInfo } from '@/lib/networks'
import { isStatusChat, statusChatIds } from '@/lib/status'
import { useStore } from '@/store'
import { useNow } from './useNow'

export interface RailNetwork {
  id: string
  /** Set when the network has several accounts and this button is for one of them. */
  account: string | null
  /** The account behind this button, also when it is the only one of its network. */
  accountId: string
  name: string
  /** The first letter of the account, to tell its button apart. */
  mark: string
  /** The colour of the account, the same as everywhere else it is shown. */
  color?: string
  /** The user's own profile photo on this account. */
  photo?: string
  problem: string | null
  /** On the computer, beside the accounts of the Cloud. */
  aside: boolean
}

export function initialOf(label: string): string {
  const letter = [...label.replace(/^[^\p{L}\p{N}]+/u, '')][0] ?? ''
  return letter.toLocaleUpperCase()
}

interface Unread {
  total: number
  channels: number
  byNetwork: Map<string, number>
  byAccount: Map<string, number>
  byLabel: Map<string, number>
}

/** The networks and labels to choose from, and what is unread in them: for the rail and for a phone. */
export function useRail(): {
  networkList: RailNetwork[]
  labelList: Label[]
  unread: Unread
  hasStatus: boolean
  hasChannels: boolean
  hasCommunities: boolean
} {
  const accounts = useStore((s) => s.accounts)
  const networks = useStore((s) => s.networks)
  const labels = useStore((s) => s.labels)
  const chats = useStore((s) => s.chats)
  const hiddenAccounts = useStore((s) => s.prefs.hiddenAccounts)
  const channelsInInbox = useStore((s) => s.prefs.channelsInInbox)
  const now = useNow()

  // One button per network; a network with several accounts gets one per account, so each can be
  // read on its own.
  const networkList = useMemo(() => {
    const byNetwork = new Map<string, Account[]>()
    for (const account of Object.values(accounts)) {
      const list = byNetwork.get(account.network)
      if (list) list.push(account)
      else byNetwork.set(account.network, [account])
    }
    const out: RailNetwork[] = []
    for (const [id, list] of byNetwork) {
      const name = networkInfo(networks, id).name
      const problemOf = (account: Account): string | null =>
        accountLevel(account) === 'warn' ? accountStatusText(account, name, now) : null
      if (list.length === 1) {
        const only = list[0] as Account
        out.push({
          id,
          account: null,
          accountId: only.id,
          name,
          mark: '',
          problem: problemOf(only),
          aside: !!only.aside,
        })
        continue
      }
      list.sort((a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || a.id.localeCompare(b.id))
      for (const account of list) {
        const label = accountLabel(account)
        out.push({
          id,
          account: account.id,
          accountId: account.id,
          name: label ? `${name} · ${label}` : name,
          mark: initialOf(label),
          color: accountMark(accounts, account.id)?.color,
          photo: account.avatar_url,
          problem: problemOf(account),
          aside: !!account.aside,
        })
      }
    }
    return out.sort((a, b) => Number(a.aside) - Number(b.aside))
  }, [accounts, networks, now])

  const labelList = useMemo(
    () =>
      Object.values(labels).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name)),
    [labels],
  )

  const unread = useMemo(() => {
    const byNetwork = new Map<string, number>()
    const byAccount = new Map<string, number>()
    const byLabel = new Map<string, number>()
    let total = 0
    let channels = 0
    for (const chat of chatList(chats).all) {
      if (chat.unread_count === 0 || chat.archived || isMuted(chat, now) || isSnoozed(chat, now))
        continue
      if (chat.request || chat.low_priority || isStatusChat(chat)) continue
      if (chat.kind === 'channel' && !channelsInInbox) {
        channels += 1
        continue
      }
      if (!hiddenAccounts.includes(chat.account_id)) total += 1
      byNetwork.set(chat.network, (byNetwork.get(chat.network) ?? 0) + 1)
      byAccount.set(chat.account_id, (byAccount.get(chat.account_id) ?? 0) + 1)
      for (const id of chat.labels) byLabel.set(id, (byLabel.get(id) ?? 0) + 1)
    }
    return { total, channels, byNetwork, byAccount, byLabel }
  }, [chats, hiddenAccounts, channelsInInbox, now])

  const hasStatus = statusChatIds(chats).length > 0

  const hasChannels = useMemo(
    () => !channelsInInbox && chatList(chats).all.some((c) => c.kind === 'channel'),
    [chats, channelsInInbox],
  )

  const hasCommunities = useMemo(() => chatList(chats).all.some((c) => c.in_community), [chats])

  return { networkList, labelList, unread, hasStatus, hasChannels, hasCommunities }
}
