import { Check, ChevronDown, Inbox as InboxIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Popover } from '@/components/Popover'
import { useRail } from '@/hooks/useRail'
import { useStore } from '@/store'
import { asideName } from './sync/elsewhere'
import { AccountIcon } from './AccountIcon'
import { LabelIcon } from './labelIcon'

interface Props {
  title: string
  /** Nothing is picked: the list shows all chats. */
  all: boolean
  onAll: () => void
}

/** On a phone: the title above the chats. A tap on it gives the networks and labels to choose from. */
export function NetworkMenu({ title, all, onAll }: Props) {
  const { networkList, labelList, unread } = useRail()
  const networkFilter = useStore((s) => s.networkFilter)
  const accountFilter = useStore((s) => s.accountFilter)
  const labelFilter = useStore((s) => s.labelFilter)
  const hidden = useStore((s) => s.prefs.hiddenAccounts)
  const { setNetworkFilter, setLabelFilter } = useStore.getState()
  if (networkList.length + labelList.length < 2) return <h1 className="truncate">{title}</h1>

  return (
    <h1 className="inbox-pick">
      <Popover
        label="Networks and labels"
        align="start"
        trigger={(p) => (
          <button type="button" {...p}>
            <span className="truncate">{title}</span>
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        )}
      >
        {(close) => {
          const item = (
            key: string,
            icon: ReactNode,
            name: string,
            on: boolean,
            pick: () => void,
            hint?: ReactNode,
          ) => (
            <button
              key={key}
              type="button"
              className="menu-item"
              aria-pressed={on}
              onClick={() => {
                close()
                pick()
              }}
            >
              {icon}
              <span className="truncate">{name}</span>
              {on ? (
                <Check size={14} className="menu-check" aria-hidden="true" />
              ) : (
                !!hint && <span className="hint">{hint}</span>
              )}
            </button>
          )
          return (
            <>
              {item('all', <InboxIcon size={20} aria-hidden="true" />, 'All chats', all, onAll)}
              {networkList.length > 0 && <div className="menu-sep" role="separator" />}
              {networkList.map((n) =>
                item(
                  n.account ?? n.id,
                  <AccountIcon accountId={n.accountId} hidden={hidden.includes(n.accountId)} />,
                  n.aside ? asideName(n.name) : n.name,
                  networkFilter === n.id && accountFilter === n.account,
                  () => {
                    setLabelFilter(null)
                    setNetworkFilter(n.id, n.account)
                  },
                  n.problem
                    ? 'needs attention'
                    : n.account
                      ? unread.byAccount.get(n.account)
                      : unread.byNetwork.get(n.id),
                ),
              )}
              {labelList.length > 0 && <div className="menu-sep" role="separator" />}
              {labelList.map((label) =>
                item(
                  label.id,
                  <span className="inbox-pick-icon">
                    <LabelIcon label={label} size={20} />
                  </span>,
                  label.name,
                  labelFilter === label.id,
                  () => {
                    setNetworkFilter(null)
                    setLabelFilter(label.id)
                  },
                  unread.byLabel.get(label.id),
                ),
              )}
            </>
          )
        }}
      </Popover>
    </h1>
  )
}
