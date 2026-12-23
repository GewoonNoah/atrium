import { Archive, Clock, Newspaper, Sparkles, TriangleAlert } from 'lucide-react'
import { useEffect } from 'react'
import type { Mailbox, MailOverview, PlannedMail } from '@/api/mail'
import { useNow } from '@/hooks/useNow'
import { isReadyAnswer } from '@/lib/mailAnswers'
import { td } from '@/lib/i18n'
import { ALL_INBOXES } from '@/lib/mail'
import { formatClock, startOfDay } from '@/lib/time'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { nothingIn } from '@/lib/today'
import { TodayChatSections, useTodayChats } from '../../TodayChats'
import { BoxMark, boxProblem } from '../BoxMark'
import { useAiReady } from '../../chatActions'
import { askSnooze } from '../later'
import { FollowLine, PlannedLine } from './lines'
import { PrepareButton } from './Ready'
import { attempt, Line, LineTool, MailLine, Page, Section } from './kit'

const DAY = 86_400_000

/** Chats and mail together. Without a mailbox, and in the browser, it is only about the chats. */
export default function Today() {
  const chats = useTodayChats()
  const none = useStore((s) => s.mail.boxes.length === 0)
  const o = useStore((s) => (none ? null : s.mail.overview))
  // The mail can still be loading: what the chats have is there at once.
  useEffect(() => {
    if (!none) void useStore.getState().loadMailOverview()
  }, [none])
  const news = useMailNews(o)
  const quiet = nothingIn(chats) && (none || !!news?.quiet)
  return (
    <Page title="Today" sub={o ? counts(o) : undefined}>
      <TodayChatSections today={chats} />
      {o && news && <MailSections o={o} news={news} />}
      {!none && !o && <span className="spinner" role="status" aria-label="Loading" />}
      {quiet && (
        <div className="empty">
          <h2>Nothing needs you now</h2>
          <p>Who waits for an answer, and what you planned for today, shows up here.</p>
          <button className="btn" onClick={() => useStore.getState().setView('inbox')}>
            To the chats
          </button>
        </div>
      )}
    </Page>
  )
}

/** What of the mail has something to say today. */
function useMailNews(o: MailOverview | null) {
  const boxes = useStore((s) => s.mail.boxes)
  const web = useStore((s) => s.mail.web)
  const now = useNow()
  if (!o) return null
  const signIns = boxes.filter((b) => b.kind === 'web' && boxProblem(b, web[b.id]))
  // Only for a page of which no unread mail is known here, or it would say everything twice.
  const pages = boxes.filter(
    (b) =>
      b.kind === 'web' &&
      b.unread > 0 &&
      !signIns.includes(b) &&
      !o.unread.messages.some((m) => m.mailbox_id === b.id),
  )
  const tomorrow = startOfDay(now + DAY)
  const going = o.planned.filter((p) => p.state === 'waiting' && p.send_at < tomorrow)
  const later = o.planned.filter((p) => p.state === 'waiting').length - going.length
  const attention = o.trouble.length + signIns.length
  const answers = useStore.getState().mail.drafts.some(isReadyAnswer)
  const quiet =
    !answers &&
    attention + o.unread.messages.length + o.unread.lists + pages.length === 0 &&
    going.length + o.waiting.due.length + o.snoozed.today.length === 0
  return { signIns, pages, going, later, attention, quiet }
}

function MailSections({
  o,
  news: { signIns, pages, going, later, attention },
}: {
  o: MailOverview
  news: NonNullable<ReturnType<typeof useMailNews>>
}) {
  const boxes = useStore((s) => s.mail.boxes)
  const web = useStore((s) => s.mail.web)
  const { openMailPage, openMail, setMailFilter } = useStore.getState()
  const ai = useAiReady()
  const answers = useStore((s) => s.mail.drafts.filter(isReadyAnswer).length)
  const seeUnread = (): void => {
    openMail(ALL_INBOXES)
    setMailFilter('unread')
  }

  return (
    <>
      {attention > 0 && (
        <Section title="Needs you">
          <ul className="mail-lines">
            {o.trouble.map((t) => (
              <Trouble key={t.outbox_id ?? t.mailbox_id} t={t} planned={o.planned} boxes={boxes} />
            ))}
            {signIns.map((b) => (
              <Line
                key={b.id}
                mark={<BoxMark box={b} size={34} />}
                title={b.name}
                sub={boxProblem(b, web[b.id])}
                warn
                onOpen={() => openMail({ mailbox: b.id, folder: null })}
              />
            ))}
          </ul>
        </Section>
      )}
      {answers > 0 && (
        <ul className="mail-lines">
          <Line
            mark={<Mark icon={Sparkles} />}
            title={answers === 1 ? '1 answer is ready' : `${answers} answers are ready`}
            sub="Written by your AI service. You read and send them."
            onOpen={() => openMailPage('ready')}
          />
        </ul>
      )}
      {o.unread.messages.length > 0 && (
        <Section
          title="Mail from people"
          action={
            <span className="mail-section-acts">
              {ai && <PrepareButton quiet />}
              <button className="link-btn" onClick={seeUnread}>
                All unread mail
              </button>
            </span>
          }
        >
          <ul className="mail-lines">
            {o.unread.messages.map((m) => (
              <MailLine key={m.id} m={m}>
                {!m.web && (
                  <LineTool icon={Clock} label="Snooze" onClick={() => askSnooze([m.id])} />
                )}
                <LineTool
                  icon={Archive}
                  label="Archive"
                  onClick={() => void useStore.getState().moveMail([m.id], { role: 'archive' })}
                />
              </MailLine>
            ))}
          </ul>
        </Section>
      )}
      {(o.unread.lists > 0 || pages.length > 0) && (
        <ul className="mail-lines">
          {o.unread.lists > 0 && (
            <Line
              mark={<Mark icon={Newspaper} />}
              title={
                o.unread.lists === 1
                  ? '1 unread newsletter'
                  : `${o.unread.lists} unread newsletters`
              }
              sub="They can wait"
              onOpen={() => openMailPage('newsletters')}
            />
          )}
          {pages.map((b) => (
            <Line
              key={b.id}
              mark={<BoxMark box={b} size={34} />}
              title={b.name}
              sub={b.unread === 1 ? '1 unread mail' : `${b.unread} unread mails`}
              onOpen={() => openMail({ mailbox: b.id, folder: null })}
            />
          ))}
        </ul>
      )}
      {(o.waiting.due.length > 0 || o.waiting.open > 0) && (
        <Section
          title="Mail without an answer"
          action={
            <button className="link-btn" onClick={() => openMailPage('waiting')}>
              {o.waiting.open === 0
                ? 'See all'
                : o.waiting.open === 1
                  ? '1 more is not due yet'
                  : `${o.waiting.open} more are not due yet`}
            </button>
          }
        >
          <ul className="mail-lines">
            {o.waiting.due.map((f) => (
              <FollowLine key={f.id} f={f} />
            ))}
          </ul>
        </Section>
      )}
      {(going.length > 0 || later > 0) && (
        <Section
          title="Mail that goes out today"
          action={
            <button className="link-btn" onClick={() => openMailPage('outbox')}>
              {later > 0 ? `${later} later` : 'See the outbox'}
            </button>
          }
        >
          <ul className="mail-lines">
            {going.map((p) => (
              <PlannedLine key={p.id} p={p} />
            ))}
          </ul>
        </Section>
      )}
      {o.snoozed.today.length > 0 && (
        <Section
          title="Mail that comes back today"
          action={
            <button className="link-btn" onClick={() => openMailPage('snoozed')}>
              See all
            </button>
          }
        >
          <ul className="mail-lines">
            {o.snoozed.today.map((m) => (
              <MailLine key={m.id} m={m} time={formatClock(m.snoozed_until ?? 0)} />
            ))}
          </ul>
        </Section>
      )}
    </>
  )
}

const counts = (o: MailOverview): string =>
  [
    o.today.received === 1 ? '1 mail came in' : `${o.today.received} mails came in`,
    o.today.sent === 1 ? '1 sent' : `${o.today.sent} sent`,
  ].join(' · ')

export function Mark({ icon: Icon, warn }: { icon: typeof Newspaper; warn?: boolean }) {
  return (
    <span className={`mail-mark${warn ? ' warn' : ''}`} aria-hidden="true">
      <Icon size={17} />
    </span>
  )
}

function Trouble({
  t,
  planned,
  boxes,
}: {
  t: MailOverview['trouble'][number]
  planned: readonly PlannedMail[]
  boxes: readonly Mailbox[]
}) {
  const box = boxes.find((b) => b.id === t.mailbox_id)
  const mail = planned.find((p) => p.id === t.outbox_id)
  const { openMailPage, openDialog } = useStore.getState()
  if (mail) {
    const subject = mail.mail.subject || 'No subject'
    return (
      <Line
        mark={<Mark icon={TriangleAlert} warn />}
        title={
          mail.state === 'unsure' ? `“${subject}” may have been sent` : `“${subject}” was not sent`
        }
        sub={
          mail.state === 'unsure'
            ? 'The connection was lost while sending. Look in your sent mail before you send it again.'
            : td(mail.error ?? '')
        }
        box={mail.mailbox_id}
        onOpen={() => openMailPage('outbox')}
      />
    )
  }
  const password = box?.state === 'needs_password'
  return (
    <Line
      mark={<Mark icon={TriangleAlert} warn />}
      title={box?.name ?? td(t.text)}
      sub={box?.error ? td(box.error) : 'Offline'}
      onOpen={() =>
        password && box
          ? openDialog({ type: 'mail-edit', id: box.id })
          : attempt(getClient().mail.reconnect(t.mailbox_id))
      }
    >
      <span className="mail-line-time">
        {!password
          ? 'Connect again'
          : box?.provider === 'microsoft'
            ? 'Sign in'
            : 'Give a new password'}
      </span>
    </Line>
  )
}
