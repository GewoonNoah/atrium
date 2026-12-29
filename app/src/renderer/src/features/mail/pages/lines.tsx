import { BellOff, CalendarClock, PenLine, Send, Trash2, FileInput } from 'lucide-react'
import { getClient } from '@/api/session'
import type { MailFollowUp, PlannedMail } from '@/api/mail'
import { Avatar } from '@/components/Avatar'
import { useNow } from '@/hooks/useNow'
import { td } from '@/lib/i18n'
import { personName } from '@/lib/mail'
import { formatMoment } from '@/lib/time'
import { useStore } from '@/store'
import { answerMail, changePlanned } from '../compose'
import { RemindMenu } from '../RemindMenu'
import { goesOut } from '../later'
import { attempt, Line, LineTool } from './kit'
import { MailFace } from '../MailFace'

const HOUR = 3_600_000

/** The mail a reminder is about. The core gives its subject and time, so it is looked up. */
async function sentMail(f: MailFollowUp): Promise<string | null> {
  const page = await getClient().mail.list({
    mailbox: f.mailbox_id,
    role: 'sent',
    q: f.subject || undefined,
    limit: 100,
  })
  const found = page.messages
    .filter((m) => m.subject === f.subject && Math.abs(m.date - f.sent_at) < HOUR)
    .sort((a, b) => Math.abs(a.date - f.sent_at) - Math.abs(b.date - f.sent_at))[0]
  if (!found) return null
  useStore.getState().adoptMail([found])
  return found.id
}

function openSent(f: MailFollowUp, then: (id: string) => void): void {
  const missing = 'This mail is not with the sent mail on this computer'
  sentMail(f).then(
    (id) => (id ? then(id) : useStore.getState().showToast(missing, { tone: 'error' })),
    () => useStore.getState().showToast(missing, { tone: 'error' }),
  )
}

export function FollowLine({ f }: { f: MailFollowUp }) {
  const now = useNow()
  const due = f.state === 'due'
  const people = f.people.join(', ')
  const { mail } = getClient()
  return (
    <Line
      mark={<Avatar name={f.people[0] ?? '?'} seed={f.people[0]} size={34} />}
      title={f.subject || 'No subject'}
      sub={
        due
          ? `To ${people}, ${formatMoment(f.sent_at, now)}. Nobody answered yet.`
          : `To ${people}, ${formatMoment(f.sent_at, now)}. Reminder on ${dayOf(f.due)}.`
      }
      box={f.mailbox_id}
      onOpen={() => openSent(f, (id) => useStore.getState().openMessageMail(id))}
    >
      {due && (
        <button
          type="button"
          className="btn"
          onClick={() => openSent(f, (id) => void answerMail(id, 'reply'))}
        >
          Write again
        </button>
      )}
      <RemindMenu
        label="Remind me later"
        onPick={(days) => attempt(mail.followLater(f.id, days), 'Reminder moved')}
      />
      <LineTool
        icon={BellOff}
        label="Do not wait any more"
        onClick={() => attempt(mail.unfollow(f.id), 'Reminder removed')}
      />
    </Line>
  )
}

const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const dayOf = (ts: number): string => day.format(ts)

const SURE = {
  waiting: null,
  review: 'Prepared by your AI agent. Read it before it goes out.',
  sending: 'Being sent right now',
  failed: 'Not sent',
  unsure: 'It may have been sent. Look in your sent mail before you send it again.',
}

export function PlannedLine({ p, all, at }: { p: PlannedMail; all?: boolean; at?: string }) {
  const now = useNow()
  const { openDialog } = useStore.getState()
  const { mail } = getClient()
  const to = [...(p.mail.to ?? []), ...(p.mail.cc ?? []), ...(p.mail.bcc ?? [])]
  const busy = p.state === 'sending'
  const trouble = p.state === 'failed' || p.state === 'unsure'
  const state =
    p.state === 'failed'
      ? `Not sent. ${td(p.error ?? '')}`
      : (SURE[p.state] ??
        (p.error
          ? `${goesOut(p.send_at, now)}. It did not work yet: ${td(p.error)}`
          : goesOut(p.send_at, now)))
  const files =
    p.files.length === 0 ? '' : p.files.length === 1 ? ' · 1 file' : ` · ${p.files.length} files`

  const send = (): void => {
    const go = (): Promise<void> => mail.sendPlanned(p.id, p.state === 'review' ? p.rev : undefined)
    if (p.state !== 'unsure') return attempt(go(), 'Sent')
    openDialog({
      type: 'confirm',
      title: 'Send this mail again?',
      text: `The connection was lost while “${p.mail.subject || 'No subject'}” was being sent, so it may have arrived already. If it did, ${to.map(personName).join(', ')} gets it twice. Look in your sent mail first.`,
      action: 'Send again',
      danger: true,
      run: async () => {
        await go()
        useStore.getState().showToast('Sent', { tone: 'done' })
      },
    })
  }
  const another = (): void =>
    openDialog({
      type: 'mail-when',
      title: 'When does it go out?',
      sub: 'Atrium has to be open at that time. Otherwise it goes out at the next start.',
      action: 'Plan',
      at: p.send_at > now ? p.send_at : undefined,
      run: async (at) => {
        await mail.changePlanned(p.id, { send_at: at, rev: p.rev })
      },
    })
  const drop = (): void =>
    openDialog({
      type: 'confirm',
      title: 'Throw this mail away?',
      text: 'It is not sent, and what you wrote is gone after this.',
      action: 'Throw away',
      danger: true,
      run: () => mail.cancelPlanned(p.id, false),
    })

  return (
    <Line
      at={at}
      mark={<MailFace who={to[0] ?? { email: '?' }} size={34} />}
      title={p.mail.subject || 'No subject'}
      sub={
        <>
          <span className={trouble ? 'warn' : undefined}>{state}</span>
          <span className="mail-line-snippet">
            {' · '}
            {to.length > 0 ? `To ${to.map(personName).join(', ')}` : 'Nobody filled in yet'}
            {files}
          </span>
        </>
      }
      box={p.mailbox_id}
      onOpen={busy ? undefined : () => changePlanned(p)}
    >
      <LineTool
        icon={Send}
        label={p.state === 'unsure' ? 'Send again' : 'Send now'}
        disabled={busy}
        onClick={send}
      />
      <LineTool icon={CalendarClock} label="Another time" disabled={busy} onClick={another} />
      {all && (
        <>
          <LineTool
            icon={PenLine}
            label="Change"
            disabled={busy}
            onClick={() => changePlanned(p)}
          />
          <LineTool
            icon={FileInput}
            label="Do not send, keep as a draft"
            disabled={busy}
            onClick={() =>
              attempt(mail.cancelPlanned(p.id, true), 'Not sent. It is in your drafts.')
            }
          />
          <LineTool icon={Trash2} label="Throw away" disabled={busy} onClick={drop} />
        </>
      )}
    </Line>
  )
}
