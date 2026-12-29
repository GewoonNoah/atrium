import { usePhoto } from '@/components/Avatar'
import { NetworkBadge } from '@/components/NetworkBadge'
import { initialOf } from '@/hooks/useRail'
import { accountMark } from '@/lib/accounts'
import { useStore } from '@/store'

/** Which of several accounts a button is for: its photo, or its letter without one. */
export function AccountBadge({
  mark,
  color,
  photo,
}: {
  mark: string
  color?: string
  photo?: string
}) {
  const { src, onError } = usePhoto(photo, 14)
  if (src)
    return (
      <span className="rail-account photo" aria-hidden="true">
        <img src={src} alt="" draggable={false} decoding="async" onError={onError} />
      </span>
    )
  if (!mark) return null
  return (
    <span className="rail-account" style={{ background: color }} aria-hidden="true">
      {mark}
    </span>
  )
}

/** The badge of an account, or nothing when it is the only one on its network. */
export function AccountMark({ accountId }: { accountId: string }) {
  const accounts = useStore((s) => s.accounts)
  const photos = useStore((s) => s.prefs.accountPhotos)
  const mark = accountMark(accounts, accountId)
  if (!mark) return null
  return (
    <AccountBadge
      mark={initialOf(mark.label)}
      color={mark.color}
      photo={photos ? accounts[accountId]?.avatar_url : undefined}
    />
  )
}

/** The logo of a network, with your photo on it when you have more accounts there. */
export function AccountIcon({
  accountId,
  hidden = false,
}: {
  accountId: string
  hidden?: boolean
}) {
  const account = useStore((s) => s.accounts[accountId])
  if (!account) return null
  return (
    <span className={`inbox-pick-icon ${hidden ? 'hidden-inbox' : ''}`}>
      <NetworkBadge id={account.network} size={20} />
      <AccountMark accountId={accountId} />
    </span>
  )
}
