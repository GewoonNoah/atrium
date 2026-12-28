import { CalendarPlus } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { MailBody, MailMessage } from '@/api/mail'
import { canOpenEvent, openEvent } from '@/lib/calendar'
import { factsIn, type When } from '@/lib/facts'
import { ownText } from '@/lib/mailText'
import { formatAddress } from '@/lib/mail'
import { useStore } from '@/store'
import { bridgeError } from '@/lib/ai'
import { MomentCard, planMoment, type MomentOf } from '../calendar/MomentCard'
import { mailWhen } from './compose'

const MOST = 3
/** Dates that count are near the top; the rest of a long mail is mostly terms. */
const LENGTH = 20_000

const aboutMail = (m: MailMessage): MomentOf => ({
  title: m.subject.replace(/^(?:(?:re|fwd?|aw|wg|tr|antw|betr)\s*:\s*)+/i, '').trim(),
  notes: `${formatAddress(m.from)}, ${mailWhen(m.date)}`,
  source: { type: 'mail', id: m.id },
})

/** The moments ahead in a mail, each once. A newsletter names many days: there only real moments. */
function momentsOf(m: MailMessage, text: string): { when: When; said: string }[] {
  const own = ownText(text).slice(0, LENGTH)
  const out = new Map<string, { when: When; said: string }>()
  for (const f of factsIn(own, m.date, Date.now())) {
    if (f.type !== 'when' || (f.day && (!f.dated || !!m.list))) continue
    const key = `${f.at} ${!!f.day}`
    if (!out.has(key)) out.set(key, { when: f, said: own.slice(f.start, f.end) })
  }
  return [...out.values()]
}

/** Above a mail with a layout: that is a page of its own, where nothing can be made to click. */
export function MailMoments({ m, body }: { m: MailMessage; body: MailBody }) {
  const [open, setOpen] = useState<{ when: When; el: HTMLElement } | null>(null)
  const found = useMemo(() => momentsOf(m, body.text ?? ''), [m, body.text])
  if (found.length === 0) return null
  return (
    <div className="mail-quiet mail-moments">
      <CalendarPlus size={13} aria-hidden="true" />
      <span>Dates in this mail</span>
      {found.slice(0, MOST).map(({ when, said }) => (
        <button
          key={when.start}
          type="button"
          className="link-btn"
          aria-haspopup="true"
          onClick={(e) => setOpen({ when, el: e.currentTarget })}
        >
          <bdi>{said.replace(/\s+/g, ' ')}</bdi>
        </button>
      ))}
      {open && (
        <MomentCard
          when={open.when}
          about={aboutMail(m)}
          anchor={{ el: open.el }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

/** Fills in an event with what the mail says; without a date in it that is the next whole hour. */
export function planMail(m: MailMessage, body: MailBody | undefined): void {
  const first = momentsOf(m, body?.text ?? '')[0]
  const about = aboutMail(m)
  if (first) return planMoment(first.when, about)
  const start = new Date().setMinutes(60, 0, 0)
  openEvent({ title: about.title, notes: about.notes, start }, about.source).catch((e: unknown) =>
    useStore
      .getState()
      .showToast(bridgeError(e, 'Could not open your calendar'), { tone: 'error' }),
  )
}
export const canPlan = canOpenEvent
