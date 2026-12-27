import { ReactionEmoji } from '@/components/ReactionEmoji'
import { reactionName } from '@/lib/customEmoji'
import { useState } from 'react'
import type { Message } from '@/api/types'
import { useStore } from '@/store'
import { Floating } from './Floating'
import { PeopleList } from './PeopleList'

interface Props {
  message: Message
  anchor: HTMLElement
  /** The emoji that was clicked; its people show first. Empty for all of them. */
  start: string
  canReact: boolean
  onClose: () => void
}

/** Who reacted with what, one line per person, with a tab per emoji. */
export function ReactionList({ message, anchor, start, canReact, onClose }: Props) {
  const [tab, setTab] = useState(start)
  const { reactions } = message
  const total = reactions.reduce((n, r) => n + r.count, 0)
  const shown = reactions.some((r) => r.key === tab) ? tab : ''
  const rows = reactions
    .filter((r) => !shown || r.key === shown)
    .flatMap((r) =>
      (
        r.people ?? r.senders.map((name) => ({ id: name, name, avatar_url: undefined, me: false }))
      ).map((p) => ({ ...p, emoji: r.key })),
    )
    .sort((a, b) => Number(b.me) - Number(a.me))
  const mine = reactions.find((r) => r.key === shown)?.me
  const toggle = (emoji: string): void => {
    void useStore.getState().toggleReaction(message, emoji)
    if (total <= 1) onClose()
  }
  return (
    <Floating
      anchor={{ el: anchor }}
      label="Reactions"
      className="float-menu who-reacted"
      side="top"
      align="end"
      onClose={onClose}
    >
      <div className="who-tabs" role="tablist" aria-label="Reactions">
        {reactions.length > 1 && (
          <button type="button" role="tab" aria-selected={!shown} onClick={() => setTab('')}>
            All {total}
          </button>
        )}
        {reactions.map((r) => (
          <button
            key={r.key}
            type="button"
            role="tab"
            aria-selected={shown === r.key}
            onClick={() => setTab(r.key)}
          >
            <span>
              <ReactionEmoji value={r.key} />
            </span>{' '}
            {r.count}
          </button>
        ))}
      </div>
      <PeopleList
        key={shown}
        rows={rows.map((p, i) => ({
          key: `${p.id}:${p.emoji}:${i}`,
          id: p.id,
          name: p.name,
          avatar_url: p.avatar_url,
          label: p.me ? (
            <button
              type="button"
              className="who-me"
              disabled={!canReact}
              onClick={() => toggle(p.emoji)}
            >
              <b>You</b>
              {canReact && <small>Click to remove</small>}
            </button>
          ) : undefined,
          end: (
            <span className="who-emoji">
              <ReactionEmoji value={p.emoji} />
            </span>
          ),
        }))}
      />
      {canReact && shown && !mine && (
        <button type="button" className="menu-item who-add" onClick={() => toggle(shown)}>
          React with {reactionName(shown)} too
        </button>
      )}
    </Floating>
  )
}
