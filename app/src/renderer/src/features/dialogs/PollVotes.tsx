import { Star } from 'lucide-react'
import type { Message } from '@/api/types'
import { plainText } from '@/lib/richtext'
import { formatMoment } from '@/lib/time'
import { useStore } from '@/store'
import { PeopleList } from '../thread-parts/PeopleList'
import { closeDialog, Modal } from './kit'

/** Who voted for what in a poll, and when. New votes show up while it is open. */
export function PollVotesDialog({ message }: { message: Message }) {
  const live = useStore(
    (s) => s.messages[message.chat_id]?.find((m) => m.id === message.id) ?? message,
  )
  const poll = live.poll ?? message.poll
  if (!poll) return null
  const now = Date.now()
  const most = Math.max(1, ...poll.options.map((o) => o.votes))
  const unnamed = poll.options.some((o) => o.votes > (o.people?.length ?? 0))
  return (
    <Modal
      label="Poll votes"
      title="Poll votes"
      sub={<span className="info-quote">{plainText(poll.question)}</span>}
      width={420}
      onClose={closeDialog}
      onSubmit={closeDialog}
      foot={
        <button type="submit" className="btn primary">
          Done
        </button>
      }
    >
      {poll.options.map((o) => (
        <section key={o.id} className="poll-votes">
          <h3>
            <bdi>{plainText(o.text)}</bdi>
            <span>
              {o.votes === 1 ? '1 vote' : `${o.votes} votes`}
              {o.votes === most && <Star size={13} fill="currentColor" aria-label="Most votes" />}
            </span>
          </h3>
          {!!o.people?.length && (
            <PeopleList
              rows={o.people.toReversed().map((p) => ({
                key: p.id,
                id: p.id,
                name: p.name,
                avatar_url: p.avatar_url,
                label: p.me ? <bdi>You</bdi> : undefined,
                end: <time>{formatMoment(p.voted_at, now)}</time>,
              }))}
            />
          )}
        </section>
      ))}
      {unnamed && <p className="info-note">The network did not say who gave the other votes.</p>}
    </Modal>
  )
}
