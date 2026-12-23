import type { ReactNode } from 'react'
import { NetworkBadge } from '@/components/NetworkBadge'
import { useRail } from '@/hooks/useRail'
import { useStore } from '@/store'
import { LabelIcon } from './labelIcon'
import { AccountBadge } from './Rail'

interface ChipProps {
  label: string
  on: boolean
  unread?: number
  warn?: boolean
  hidden?: boolean
  onClick: () => void
  children: ReactNode
}

function Chip({ label, on, unread = 0, warn, hidden, onClick, children }: ChipProps) {
  return (
    <button
      type="button"
      className={`net-chip ${hidden ? 'hidden-inbox' : ''}`}
      aria-label={[label, unread > 0 && `${unread} unread`, warn && 'needs attention']
        .filter(Boolean)
        .join(', ')}
      aria-pressed={on}
      onClick={(event) => {
        event.currentTarget.scrollIntoView({ inline: 'nearest', block: 'nearest' })
        onClick()
      }}
    >
      {children}
      {unread > 0 && <span className="rail-dot" aria-hidden="true" />}
      {warn && <span className="rail-warn" aria-hidden="true" />}
    </button>
  )
}

/** On a phone: the networks and labels in a row above the chats. A second tap shows all again. */
export function NetworkStrip() {
  const { networkList, labelList, unread } = useRail()
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const hidden = useStore((s) => s.prefs.hiddenAccounts)
  const photos = useStore((s) => s.prefs.accountPhotos)
  const { setNetworkFilter, setLabelFilter } = useStore.getState()
  if (networkList.length + labelList.length < 2) return null
  return (
    <div className="net-strip" role="group" aria-label="Networks and labels">
      {networkList.map((n) => {
        const on = networkFilter === n.id && accountFilter === n.account
        return (
          <Chip
            key={n.account ?? n.id}
            label={n.name}
            on={on}
            unread={n.account ? unread.byAccount.get(n.account) : unread.byNetwork.get(n.id)}
            warn={!!n.problem}
            hidden={hidden.includes(n.accountId)}
            onClick={() => (on ? setNetworkFilter(null) : setNetworkFilter(n.id, n.account))}
          >
            <NetworkBadge id={n.id} size={24} />
            <AccountBadge mark={n.mark} color={n.color} photo={photos ? n.photo : undefined} />
          </Chip>
        )
      })}
      {networkList.length > 0 && labelList.length > 0 && <span className="net-sep" />}
      {labelList.map((label) => (
        <Chip
          key={label.id}
          label={`Label ${label.name}`}
          on={labelFilter === label.id}
          unread={unread.byLabel.get(label.id)}
          onClick={() => setLabelFilter(labelFilter === label.id ? null : label.id)}
        >
          <LabelIcon label={label} size={20} />
        </Chip>
      ))}
    </div>
  )
}
