import { Copy, EyeOff, Newspaper, TriangleAlert, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { MailInsight, MailMessage } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { td } from '@/lib/i18n'
import { formatWake } from '@/lib/time'
import { useStore } from '@/store'
import { copyCode } from './CodeChip'
import { askLeave } from './leave'

/** What stands out in a mail. Without an answer there is simply nothing to say. */
export function useInsight(id: string, ready: boolean): MailInsight | null {
  const [found, setFound] = useState<MailInsight | null>(null)
  useEffect(() => {
    // After the text, so that this never makes a mail open slower.
    if (!ready) return
    let live = true
    getClient()
      .mail.insight(id)
      .then(
        (i) => live && setFound(i),
        () => undefined,
      )
    return () => {
      live = false
    }
  }, [id, ready])
  return found
}

const trackerText = (list: MailInsight['trackers']): string => {
  const n = list.reduce((sum, t) => sum + t.count, 0)
  const names = [...new Set(list.map((t) => t.name))].join(', ')
  return n === 1
    ? `Blocked 1 tracker (${names}) that tells the sender when you read this.`
    : `Blocked ${n} trackers (${names}) that tell the sender when you read this.`
}

/** The lines between the head of a mail and its text. */
export function InsightLines({
  m,
  insight,
  images,
}: {
  m: MailMessage
  insight: MailInsight | null
  /** Pictures from the internet are on, and a tracker is one of those. */
  images: boolean
}) {
  const now = useNow()
  const { snoozeMail } = useStore.getState()
  const warnings = insight?.warnings ?? []
  // With something to look twice at, the rest belongs to the same story.
  const careful = warnings.some((w) => w.level === 'caution')
    ? [...warnings].sort((a, b) => Number(b.level === 'caution') - Number(a.level === 'caution'))
    : []
  const good = careful.length > 0 ? [] : warnings
  return (
    <>
      {insight?.code && (
        <div className="mail-code">
          <span>Your code</span>
          <b>{insight.code.text}</b>
          <button className="btn" onClick={() => copyCode(insight.code?.text ?? '')}>
            <Copy size={14} aria-hidden="true" /> Copy
          </button>
        </div>
      )}
      {careful.length > 0 && (
        <div className="mail-caution" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <div>
            <b>Look twice at this mail</b>
            {careful.map((w) => (
              <p key={w.kind + w.text}>{td(w.text)}</p>
            ))}
          </div>
        </div>
      )}
      {!!m.snoozed_until && (
        <p className="mail-quiet">
          <Undo2 size={13} aria-hidden="true" />
          <span>{`Snoozed. Comes back ${formatWake(m.snoozed_until, now)}.`}</span>
          <button className="link-btn" onClick={() => void snoozeMail([m.id], 0)}>
            Back to the inbox now
          </button>
        </p>
      )}
      {good.map((w) => (
        <p key={w.kind + w.text} className="mail-quiet">
          <span>{td(w.text)}</span>
        </p>
      ))}
      {!!insight?.trackers.length && !images && (
        <p
          className="mail-quiet"
          title={insight.trackers.map((t) => `${t.name}: ${t.host}`).join('\n')}
        >
          <EyeOff size={13} aria-hidden="true" />
          <span>{trackerText(insight.trackers)}</span>
        </p>
      )}
      {insight?.list && (
        <p className="mail-quiet">
          <Newspaper size={13} aria-hidden="true" />
          <span>This is a newsletter.</span>
          {!m.web && (
            <button className="link-btn" onClick={() => void askLeave(m.id)}>
              Unsubscribe
            </button>
          )}
        </p>
      )}
    </>
  )
}
