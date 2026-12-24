import type { CSSProperties } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { accountMark } from '@/lib/accounts'
import { useStore } from '@/store'
import { AccountAvatar } from './AccountAvatar'

/**
 * Which of several accounts of one network something is on: its name on a tint of its colour. Shows
 * nothing when the network has only one account.
 */
export function AccountTag({ accountId }: { accountId: string }) {
  const mark = useStore(useShallow((s) => accountMark(s.accounts, accountId)))
  if (!mark) return null
  return (
    <span
      className="account-tag"
      style={{ '--account': mark.color } as CSSProperties}
      title={`Via ${mark.label}`}
    >
      <bdi className="truncate">{mark.label}</bdi>
    </span>
  )
}

const MAX_PHOTOS = 3

/**
 * The accounts a row in the chat list is on. One has its name; for more of them, or in a compact
 * list, there is only room for the photos.
 */
export function AccountTags({ accountIds, compact }: { accountIds: string[]; compact: boolean }) {
  const marked = useStore(
    useShallow((s) => accountIds.filter((id) => accountMark(s.accounts, id) !== null)),
  )
  const names = useStore((s) =>
    marked.map((id) => accountMark(s.accounts, id)?.label ?? '').join(', '),
  )
  const [first] = marked
  if (!first) return null
  if (marked.length === 1 && !compact) return <AccountTag accountId={first} />
  // A fourth photo takes no more room than "+1".
  const shown = marked.length > MAX_PHOTOS + 1 ? marked.slice(0, MAX_PHOTOS) : marked
  return (
    <span className="account-photos" role="img" aria-label={`Via ${names}`} title={`Via ${names}`}>
      {shown.map((id) => (
        <AccountAvatar key={id} accountId={id} size={18} plain />
      ))}
      {marked.length > shown.length && <span>+{marked.length - shown.length}</span>}
    </span>
  )
}
