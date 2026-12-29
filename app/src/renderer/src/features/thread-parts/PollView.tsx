import { Tick } from '@/components/Tick'
import { Avatar } from '@/components/Avatar'
import { Check } from 'lucide-react'
import type { Message } from '@/api/types'
import { plainText } from '@/lib/richtext'
import { useStore } from '@/store'

/** So many faces next to an option; the rest is in the list of votes. */
const MAX_FACES = 3

/** A poll with a bar per option. Votes go out as you click; a second click takes yours back. */
export function PollView({ message }: { message: Message }) {
  const poll = message.poll
  const settled = message.status !== 'pending' && message.status !== 'failed'
  if (!poll) return null
  const multiple = poll.max_choices > 1
  const total = Math.max(
    1,
    multiple ? poll.total_voters : poll.options.reduce((n, o) => n + o.votes, 0),
  )
  const mine = poll.options.filter((o) => o.me).map((o) => o.id)
  const canVote = settled && !poll.closed

  const toggle = (id: string): void => {
    const { vote, showToast } = useStore.getState()
    if (!multiple) {
      void vote(message, mine.includes(id) ? [] : [id])
      return
    }
    if (mine.includes(id)) {
      void vote(
        message,
        mine.filter((m) => m !== id),
      )
    } else if (mine.length >= poll.max_choices) {
      showToast(`You can pick up to ${poll.max_choices}`)
    } else {
      void vote(message, [...mine, id])
    }
  }

  const votes = poll.total_voters
  const known = poll.options.some((o) => o.people?.length)
  return (
    <div className="poll" role="group" aria-label={`Poll: ${poll.question}`}>
      <b className="poll-question">{plainText(poll.question)}</b>
      <span className="poll-hint">
        {poll.closed ? 'Poll closed' : multiple ? 'Pick one or more' : 'Pick one'}
      </span>
      <ul>
        {poll.options.map((o) => (
          <li key={o.id}>
            <button
              type="button"
              className="poll-option"
              aria-pressed={o.me}
              disabled={!canVote}
              title={o.voters.length > 0 ? o.voters.join(', ') : undefined}
              onClick={() => toggle(o.id)}
            >
              <span
                className="poll-bar"
                style={{ width: `${Math.round((o.votes / total) * 100)}%` }}
              />
              <span className={`poll-mark ${multiple ? 'square' : ''}`} aria-hidden="true">
                {o.me && <Check size={11} strokeWidth={3} />}
              </span>
              <span className="poll-text">{o.text}</span>
              {!!o.people?.length && (
                <span className="poll-faces" aria-hidden="true">
                  {o.people.slice(-MAX_FACES).map((p) => (
                    <Avatar key={p.id} name={p.name} seed={p.id} url={p.avatar_url} size={20} />
                  ))}
                </span>
              )}
              <span className="poll-count">{o.votes}</span>
              <Tick />
            </button>
          </li>
        ))}
      </ul>
      <span className="poll-total">{votes === 1 ? '1 vote' : `${votes} votes`}</span>
      {known && (
        <button
          type="button"
          className="poll-who"
          onClick={() => useStore.getState().openDialog({ type: 'poll-votes', message })}
        >
          View votes
        </button>
      )}
    </div>
  )
}
