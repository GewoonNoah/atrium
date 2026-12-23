import type { Message } from '@/api/types'
import { reachOf } from '@/lib/deliveries'
import { displayName } from '@/lib/files'
import { gist } from '@/lib/moments'
import { formatClock, formatDayLabel, formatMoment, formatSpan } from '@/lib/time'
import { useStore } from '@/store'
import { useMembers } from '../members'
import { PeopleList } from '../thread-parts/PeopleList'
import { useDeliveries } from '../thread-parts/useDeliveries'
import { useReads } from '../thread-parts/useReads'
import { closeDialog, Empty, errorMessage, Loading, Modal } from './kit'

const STATE = {
  pending: 'Sending',
  sent: 'Sent, not delivered yet',
  delivered: 'Delivered, not read yet',
  read: 'Read',
  failed: 'Not sent',
}

/** When a message was sent and changed, who read it or got it at what time, and who did not. */
export function MessageInfoDialog({ message }: { message: Message }) {
  const { reads, failure } = useReads(message)
  const inGroup = useStore((s) => s.chats[message.chat_id]?.kind === 'group')
  const { people } = useMembers(inGroup ? message.chat_id : null)
  const live = useStore(
    (s) => s.messages[message.chat_id]?.find((m) => m.id === message.id) ?? message,
  )
  // Only in a group of your own message: in a direct chat its state says it all.
  const out = live.status !== 'pending' && live.status !== 'failed'
  const spread = inGroup && live.sender.is_me && out
  const { deliveries, loading } = useDeliveries(spread ? live.id : null)
  const now = Date.now()

  const error = failure ? errorMessage(failure, 'Could not load who read this.') : null
  // Someone who left can still be among the readers; then the number of members says nothing.
  const others = people?.filter((p) => !p.is_me && p.id !== live.sender.id) ?? null
  const total = others?.length ?? 0
  const of = (n: number): string | number => (total >= n ? `${n} of ${total}` : n)
  const { delivered, missing } = reachOf(deliveries, reads, others)
  // Nothing is left to ask when everyone has read it.
  const everyone = others !== null && (reads?.length ?? 0) >= total
  const unknown = spread && !loading && !!reads && !everyone && !deliveries?.complete
  const state = unknown && live.status === 'sent' ? 'Sent' : STATE[live.status]

  const full = (ts: number): string => `${formatDayLabel(ts, now)} ${formatClock(ts)}`
  return (
    <Modal
      label="Message info"
      title="Message info"
      sub={<span className="info-quote">{displayName(gist(live))}</span>}
      width={420}
      onClose={closeDialog}
      onSubmit={closeDialog}
      error={error}
      foot={
        <button type="submit" className="btn primary">
          Done
        </button>
      }
    >
      <dl className="info-facts">
        <dt>{live.sender.is_me ? 'Sent' : `From ${displayName(live.sender.name)}`}</dt>
        <dd>{full(live.timestamp)}</dd>
        {live.edited_at && (
          <>
            <dt>Edited</dt>
            <dd>
              {full(live.edited_at)}, after {formatSpan(live.edited_at - live.timestamp)}
            </dd>
          </>
        )}
        {live.sender.is_me && reads?.length === 0 && !loading && !deliveries?.complete && (
          <>
            <dt>State</dt>
            <dd>{state}</dd>
          </>
        )}
      </dl>
      {reads === null && !error && <Loading />}
      {reads && reads.length > 0 && (
        <>
          <h3 className="info-head">
            Read by <span>{of(reads.length)}</span>
          </h3>
          <PeopleList
            rows={reads.map((r) => ({
              key: r.person_id,
              id: r.person_id,
              name: r.name,
              avatar_url: r.avatar_url,
              end: <time>{r.read_at ? formatMoment(r.read_at, now) : 'time unknown'}</time>,
            }))}
          />
        </>
      )}
      {delivered.length > 0 && (
        <>
          <h3 className="info-head">
            Delivered, not read yet <span>{of(delivered.length)}</span>
          </h3>
          <PeopleList
            rows={delivered.map((d) => ({
              key: d.person_id,
              id: d.person_id,
              name: d.name,
              avatar_url: d.avatar_url,
              end: <time>{formatMoment(d.delivered_at, now)}</time>,
            }))}
          />
        </>
      )}
      {missing && missing.length > 0 && (
        <>
          <h3 className="info-head">
            Not delivered yet <span>{of(missing.length)}</span>
          </h3>
          <PeopleList
            rows={missing.map((p) => ({
              key: p.id,
              id: p.id,
              name: p.name,
              avatar_url: p.avatar_url,
            }))}
          />
        </>
      )}
      {unknown && (
        <p className="info-note">
          {live.network === 'whatsapp'
            ? 'Who did not get this message is not known. Atrium keeps that for newer messages.'
            : 'This network does not say who got a message in a group.'}
        </p>
      )}
      {reads?.length === 0 && !live.sender.is_me && !error && (
        <Empty>The network did not say who else read this.</Empty>
      )}
    </Modal>
  )
}
