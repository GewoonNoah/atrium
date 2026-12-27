import { Check, CheckCheck, CircleAlert, Clock } from 'lucide-react'
import { useEffect, useState, type ComponentProps } from 'react'
import type { Message, Receipt } from '@/api/types'
import { Avatar } from '@/components/Avatar'
import { firstNames } from '@/lib/people'
import { formatClock, formatMoment } from '@/lib/time'
import { td } from '@/lib/i18n'
import { ROBOT_CHECK, ROBOT_FLOW } from '@/lib/robotCheck'
import { useStore } from '@/store'
import { HoverCard, useHoverCard } from './HoverCard'
import { useReads } from './useReads'

const MAX_SEEN = 5

const showInfo = (message: Message): void =>
  useStore.getState().openDialog({ type: 'message-info', message })

/** Small faces under a message in a group: who has read up to here. Point at them for names. */
export function SeenBy({ people, message }: { people: Receipt[]; message: Message }) {
  const { card, enter, leave, keep, close } = useHoverCard<true>()
  if (people.length === 0) return null
  const shown = people.slice(0, MAX_SEEN)
  return (
    <>
      <button
        type="button"
        className="seen"
        aria-label={`Seen by ${firstNames(people.map((p) => p.name))}. Show when`}
        onPointerEnter={(event) => enter(event, true)}
        onPointerLeave={leave}
        onClick={() => {
          close()
          showInfo(message)
        }}
      >
        {shown.map((p) => (
          <span key={p.person_id}>
            <Avatar name={p.name} seed={p.person_id} url={p.avatar_url} size={16} />
          </span>
        ))}
        {people.length > MAX_SEEN && <span className="seen-more">+{people.length - MAX_SEEN}</span>}
      </button>
      {card && (
        <ReadCard
          message={message}
          people={people}
          place={card.place}
          onKeep={keep}
          onLeave={leave}
          onClose={close}
        />
      )}
    </>
  )
}

/** Everyone who read the message, also those whose face has moved on to a later one. */
function ReadCard({
  message,
  people,
  ...card
}: { message: Message; people: Receipt[] } & Pick<
  ComponentProps<typeof HoverCard>,
  'place' | 'onKeep' | 'onLeave' | 'onClose'
>) {
  const { reads } = useReads(message)
  const now = Date.now()
  const list = reads && reads.length > 0 ? reads : people
  return (
    <HoverCard
      {...card}
      head={
        <>
          <CheckCheck size={15} aria-hidden="true" />
          Read by {list.length}
        </>
      }
      people={list.map((p) => ({
        id: p.person_id,
        name: p.name,
        avatar_url: p.avatar_url,
        note: p.read_at ? formatMoment(p.read_at, now) : undefined,
      }))}
      onAll={() => showInfo(message)}
    />
  )
}

function useSecondsLeft(until: number | undefined): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (until === undefined) return
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [until])
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000))
}

/** "Sending in 3 s. Undo", for a message that is still being held back. */
export function HeldLine({ message }: { message: Message }) {
  const txn = message.client_txn_id ?? ''
  const until = useStore((s) => s.held[txn])
  const left = useSecondsLeft(until)
  if (until === undefined) return null
  return (
    <span className="msg-meta held">
      <Clock size={12} aria-hidden="true" />
      Sending in {left} s
      <button type="button" className="link-btn" onClick={() => useStore.getState().undoSend(txn)}>
        Undo
      </button>
    </span>
  )
}

const LABEL = { pending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read' } as const

/** The small line under the last message of a group: time, and for your own message its state. */
export function MetaLine({
  message,
  withState,
  readAt,
  seenBy,
  showTime = true,
}: {
  message: Message
  withState: boolean
  readAt?: number
  seenBy?: Receipt[]
  showTime?: boolean
}) {
  const time = formatClock(message.timestamp)
  if (message.status === 'pending') {
    return message.client_txn_id ? <HeldOr message={message} time={showTime ? time : ''} /> : null
  }
  if (message.status === 'failed') return null
  const state = withState && message.sender.is_me ? message.status : null
  const group = seenBy && seenBy.length > 0
  return (
    <span className="msg-meta">
      {showTime && <span className="meta-time">{time}</span>}
      {state && !group && (
        <button type="button" className={`state ${state}`} onClick={() => showInfo(message)}>
          {state === 'sent' ? (
            <Check size={12} aria-hidden="true" />
          ) : (
            <CheckCheck size={12} aria-hidden="true" />
          )}
          {LABEL[state]}
          {state === 'read' && readAt ? ` ${formatMoment(readAt, Date.now())}` : ''}
        </button>
      )}
      {group && <SeenBy people={seenBy} message={message} />}
    </span>
  )
}

function HeldOr({ message, time }: { message: Message; time: string }) {
  const held = useStore((s) => s.held[message.client_txn_id ?? ''] !== undefined)
  // It goes out by itself once the network is back, so say what it waits for.
  const waiting = useStore((s) => {
    const state = s.accounts[message.account_id]?.state
    return state === 'connecting' || state === 'transient_disconnect'
  })
  if (held) return <HeldLine message={message} />
  return (
    <span className="msg-meta">
      {time && <span className="meta-time">{time}</span>}
      {/* Most messages leave within a second, so only a slow one says that it is on its way. */}
      <span key={String(waiting)} className={`state pending ${waiting ? '' : 'slow'}`}>
        {waiting ? 'Waiting for a connection…' : 'Sending…'}
      </span>
    </span>
  )
}

export function FailedLine({ message }: { message: Message }) {
  const check = (): void => {
    const state = useStore.getState()
    state.setView('add-account')
    void state.startLogin(message.network, ROBOT_FLOW, message.account_id)
  }
  return (
    <span className="msg-failed" role="alert">
      <CircleAlert size={13} aria-hidden="true" />
      <span>Not sent{message.error ? `: ${td(message.error)}` : ''}</span>
      {message.error === ROBOT_CHECK && (
        <button type="button" className="link-btn" onClick={check}>
          Do the check
        </button>
      )}
      {(message.client_txn_id || !message.id.startsWith('pending:')) && (
        <button
          type="button"
          className="link-btn"
          onClick={() => void useStore.getState().retrySend(message)}
        >
          Try again
        </button>
      )}
    </span>
  )
}
