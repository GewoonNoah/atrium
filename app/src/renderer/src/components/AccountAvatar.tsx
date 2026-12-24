import { accountLabel } from '@/lib/accounts'
import { useStore } from '@/store'
import { Avatar } from './Avatar'

/** The user's own photo on an account, with the logo of its network, as people have in the chat list. */
export function AccountAvatar({
  accountId,
  size,
  plain = false,
}: {
  accountId: string
  size: number
  /** Without the logo, where the network is shown already. */
  plain?: boolean
}) {
  const account = useStore((s) => s.accounts[accountId])
  if (!account) return null
  return (
    <Avatar
      name={accountLabel(account)}
      seed={account.id}
      url={account.avatar_url}
      size={size}
      networks={plain ? undefined : [account.network]}
    />
  )
}
