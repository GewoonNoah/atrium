import {
  Bell,
  CalendarDays,
  CircleDashed,
  CopyPlus,
  ExternalLink,
  Lock,
  Mail,
  MapPin,
  Merge,
  MessageCircle,
  Repeat,
  SquareCheck,
  Tag,
  Text,
  UserCheck,
  Users,
  Video,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { CalendarDraft, CalendarItem } from '@/api/calendar'
import { copiesOf, twinsOf } from '@/lib/mergeEvents'
import { alertText, answersText, isOwn, ownAddresses, ownAnswer } from '@/lib/eventPeople'
import { sourceOf, type EventSource } from '@/lib/eventSource'
import { displayName } from '@/lib/files'
import { answerLabel, repeatText } from '@/lib/invite'
import { realHost } from '@/lib/linkHost'
import { linkify } from '@/lib/links'
import { comboOf } from '@/lib/hotkeys'
import { isMac, isTypingTarget } from '@/lib/keys'
import { placeUrl } from '@/lib/location'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { isAppleTouch } from '@/web/installed'
import { closeDialog, Modal } from '../dialogs/kit'
import { isLong, shownItems, spanOf } from '@/lib/agenda'
import { useNow } from '@/hooks/useNow'
import { colorOfCalendar } from '@/lib/eventColor'
import { colorStyle, useEventColor } from './colors'
import { DayGlance } from './DayGlance'
import { keepApart, mergeThese, useCalendarNames } from './merge'
import { People } from './People'
import { eventLines, eventWhen, titleOf, untilText } from './text'

/** Everything about one event, and what you can do with it. */
export function EventDialog({ event: e }: { event: CalendarItem }) {
  const calendar = useCalendar((s) => s.overview?.calendars.find((c) => c.id === e.calendar_id))
  const calendars = useCalendar((s) => s.overview?.calendars)
  const own = useStore((s) => s.prefs.calendarColors)
  const accounts = useCalendar((s) => s.overview?.accounts)
  const boxes = useStore((s) => s.mail.boxes)
  const me = useMemo(
    () => ownAddresses(accounts ?? [], calendars ?? [], boxes),
    [accounts, calendars, boxes],
  )
  const [source] = useState(() => sourceOf(e))
  const names = useCalendarNames()
  const writable = calendars?.filter((c) => !c.read_only).map((c) => c.id)
  const copies = copiesOf(e)
  const twins = useTwins(e)
  const colorOf = useEventColor()
  const now = useNow()
  const [start, end] = spanOf(e)
  const until = e.day || end <= now ? '' : untilText(start, now)
  const [on, times] = eventLines(e)
  const [asking, setAsking] = useState(false)
  const guests = e.guests ?? 0
  const people = e.people ?? []
  const unnamed = guests - people.filter((p) => !p.organizer || p.answer).length
  const answer = ownAnswer(e, me)
  const map = placeUrl(e.place ?? '', isMac || isAppleTouch())
  const others = people.filter((p) => p.email && !p.room && !isOwn(me, p.email))
  const elsewhere = (e.also_in ?? []).filter((id) => !copies.some((c) => c.calendar_id === id))
  const dates = [
    e.created ? `Made on ${made.format(e.created)}` : '',
    e.changed ? `Changed on ${made.format(e.changed)}` : '',
  ].filter(Boolean)
  const remove = (series: boolean): void => {
    useCalendar.getState().remove(e, series)
    closeDialog()
  }
  const edit = (): void => useStore.getState().openDialog({ type: 'calendar-edit', event: e })
  const join = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || isTypingTarget(event.target) || asking) return
      const key = comboOf(event)
      if (key === 'e' && e.can_edit)
        useStore.getState().openDialog({ type: 'calendar-edit', event: e })
      else if (key === 'delete' && e.can_edit) setAsking(true)
      else if (key === 'j' && join.current) join.current.click()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [e, asking])
  const foot = asking ? (
    <>
      <button type="button" className="btn" onClick={() => setAsking(false)}>
        Keep it
      </button>
      {e.repeats && (
        <button type="button" className="btn danger" onClick={() => remove(true)}>
          The whole series
        </button>
      )}
      <button type="button" className="btn danger" onClick={() => remove(false)}>
        {e.repeats ? 'Only this time' : 'Delete'}
      </button>
    </>
  ) : (
    <>
      {e.can_edit && (
        <span className="dlg-extra">
          <button
            type="button"
            className="btn danger"
            title="Delete  Del"
            onClick={() => setAsking(true)}
          >
            Delete
          </button>
        </span>
      )}
      <button type="button" className="btn" data-autofocus onClick={closeDialog}>
        Close
      </button>
      {e.can_edit && (
        <button
          type="button"
          className={`btn${e.link ? '' : ' primary'}`}
          title="Edit  E"
          onClick={edit}
        >
          Edit
        </button>
      )}
      {e.link && (
        <a
          ref={join}
          className="btn primary"
          href={e.link}
          target="_blank"
          rel="noreferrer noopener"
          title="Join now  J"
        >
          <Video size={15} aria-hidden="true" /> Join now
        </a>
      )}
    </>
  )
  return (
    <Modal
      label={titleOf(e)}
      title={titleOf(e)}
      head={
        <div className="cal-title" style={colorOf(e)}>
          <h2>
            <bdi>{titleOf(e)}</bdi>
          </h2>
          <p>{on}</p>
          {(times || until) && (
            <p>
              {times}
              {until && (
                <span className="cal-until">{until === 'now' ? 'Going on now' : until}</span>
              )}
            </p>
          )}
        </div>
      }
      width={460}
      onClose={closeDialog}
      foot={foot}
    >
      {!isLong(e) && <DayGlance event={e} />}
      {(e.place || e.page || source) && (
        <div className="cal-group">
          {e.place && (
            <Row icon={<MapPin size={17} />} label="Place">
              {map ? (
                <a href={map} target="_blank" rel="noreferrer noopener" title="Show on the map">
                  <bdi>{e.place}</bdi>
                </a>
              ) : (
                <bdi>{e.place}</bdi>
              )}
            </Row>
          )}
          {source && <From source={source} />}
          {e.page && (
            <Row icon={<ExternalLink size={17} />} label="On the web">
              <a href={e.page} target="_blank" rel="noreferrer noopener" title={e.page}>
                {realHost(e.page)}
              </a>
            </Row>
          )}
        </div>
      )}
      {(guests > 0 || people.length > 0) && (
        <div className="cal-group">
          <Row icon={<Users size={17} />} label="Guests">
            {answersText(e) || guests || people.length}
          </Row>
          {answer !== null && (
            <Row icon={<UserCheck size={17} />} label="Your answer">
              {answer ? answerLabel(answer) : 'Not answered yet'}
            </Row>
          )}
          {people.length > 0 && <People people={people} own={me} />}
          {people.length > 0 && unnamed > 0 && (
            <p className="cal-more">{unnamed === 1 ? 'And 1 more' : `And ${unnamed} more`}</p>
          )}
        </div>
      )}
      <div className="cal-group">
        {copies.map((copy) => {
          const c = calendars?.find((o) => o.id === copy.calendar_id)
          const account = accounts?.find((a) => a.id === c?.account_id)
          return (
            c && (
              <Row key={copy.id} icon={<CalendarDays size={17} />} label="Calendar">
                <span className="cal-where">
                  <span>
                    <i
                      className="cal-dot"
                      style={colorStyle(colorOfCalendar(c, own))}
                      aria-hidden="true"
                    />
                    <bdi>{c.name}</bdi>
                  </span>
                  <small>{c.group || account?.email || account?.name}</small>
                </span>
              </Row>
            )
          )
        })}
        {elsewhere.length > 0 && (
          <Row icon={<CalendarDays size={17} />} label="Also in">
            <bdi>
              {elsewhere
                .map((id) => calendars?.find((c) => c.id === id)?.name)
                .filter(Boolean)
                .join(', ')}
            </bdi>
          </Row>
        )}
        {e.merged && (
          <Line icon={<Merge size={17} />}>
            {`Merged from ${copies.length} events.`}{' '}
            {e.can_edit &&
              (copies.every((c) => c.can_edit)
                ? 'A change goes to each of them.'
                : 'A change only goes to those that you can change.')}{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                closeDialog()
                keepApart(copies)
              }}
            >
              Unmerge
            </button>
          </Line>
        )}
        {twins.length > 0 && !e.saving && (
          <Line icon={<Merge size={17} />}>
            {`Also at this time in ${names({ ...e, merged: twins })}.`}{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                closeDialog()
                mergeThese([...copies, ...twins])
              }}
            >
              Merge
            </button>
          </Line>
        )}
      </div>
      <More e={e} />
      {e.notes && (
        <div className="cal-group">
          <Line icon={<Text size={17} aria-label="Notes" />}>
            <span className="cal-notes" dir="auto">
              {linkify(e.notes).map((part, i) =>
                part.type === 'text' ? (
                  part.value
                ) : (
                  <a key={i} href={part.href} target="_blank" rel="noreferrer noopener">
                    {part.value}
                  </a>
                ),
              )}
            </span>
          </Line>
        </div>
      )}
      <div className="cal-group">
        <button
          type="button"
          className="cal-prop"
          onClick={() =>
            useStore.getState().openDialog({ type: 'mail-share', share: { text: shareText(e) } })
          }
        >
          <MessageCircle size={17} aria-hidden="true" />
          <span className="cal-prop-name">Send to a chat…</span>
        </button>
        {writable && writable.length > 0 && !e.saving && (
          <button
            type="button"
            className="cal-prop"
            onClick={() =>
              useStore.getState().openDialog({ type: 'calendar-edit', start: copyOf(e, writable) })
            }
          >
            <CopyPlus size={17} aria-hidden="true" />
            <span className="cal-prop-name">Make a copy…</span>
          </button>
        )}
        {boxes.length > 0 && others.length > 0 && (
          <button
            type="button"
            className="cal-prop"
            onClick={() => {
              closeDialog()
              useStore.getState().startMail({
                to: others.map((p) => ({ name: p.name, email: p.email! })),
                subject: titleOf(e),
              })
            }}
          >
            <Mail size={17} aria-hidden="true" />
            <span className="cal-prop-name">
              {others.length === 1 ? 'Mail the other guest' : 'Mail the other guests'}
            </span>
          </button>
        )}
      </div>
      {dates.length > 0 && <p className="dlg-meta">{dates.join(' · ')}</p>}
      {!e.can_edit && !e.saving && (
        <p className="dlg-meta">
          {calendar?.read_only
            ? 'You can only look at this calendar.'
            : 'Only who made this event can change it.'}
        </p>
      )}
      {asking && (
        <p className="dlg-note" role="alert">
          {guests > 0
            ? 'Delete this event? Other people are invited, and your calendar may tell them.'
            : e.merged
              ? 'Delete this event? It goes from every calendar where you can change it.'
              : 'Delete this event? It also goes from your calendar elsewhere.'}
        </p>
      )}
    </Modal>
  )
}

/** The events in the calendars on the page that are the same as this one, but stand apart. */
function useTwins(e: CalendarItem): CalendarItem[] {
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  return useMemo(() => {
    const [start, end] = spanOf(e)
    const copies = new Set(copiesOf(e).map((c) => c.id))
    const near = shownItems(months, waiting, calendars ?? [], start, Math.max(end, start + 1))
    return twinsOf(e, near).filter((c) => !copies.has(c.id) && !c.saving)
  }, [e, months, waiting, calendars])
}

const made = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** The same event once more, to put at another time or in another calendar. Nobody is invited to it. */
const copyOf = (e: CalendarItem, writable: string[]): Partial<CalendarDraft> => ({
  title: e.title,
  start: e.start,
  end: e.end,
  day: e.day,
  last_day: e.last_day,
  place: e.place,
  notes: e.notes,
  link: e.link,
  ...(writable.includes(e.calendar_id) && { calendar_id: e.calendar_id }),
})

/** What a chat gets: the event in a few lines, to change before it is sent. */
const shareText = (e: CalendarItem): string =>
  [titleOf(e), eventWhen(e), e.place, e.link].filter(Boolean).join('\n')

/** What the calendar knows more about it. */
function More({ e }: { e: CalendarItem }) {
  const series = useCalendar((s) => !!s.overview?.series)
  const alerts = e.alerts ?? []
  const tags = e.tags ?? []
  const status = [
    e.tentative ? 'Not sure yet' : '',
    e.free ? 'Shown as free' : '',
    e.private ? 'Private' : '',
  ].filter(Boolean)
  if (!e.repeats && !e.task && alerts.length + status.length + tags.length === 0) return null
  return (
    <div className="cal-group">
      {e.repeats && (
        <Line icon={<Repeat size={17} />}>
          {e.rule ? `${repeatText(e.rule)}.` : 'This event repeats.'}{' '}
          {e.can_edit && !series && (
            <span className="cal-soft">A change is only for this time.</span>
          )}
        </Line>
      )}
      {alerts.length > 0 && (
        <Row icon={<Bell size={17} />} label="Alert">
          <span className="cal-where">
            {alerts.map((minutes) => (
              <span key={minutes}>{alertText(minutes, !!e.day)}</span>
            ))}
          </span>
        </Row>
      )}
      {status.length > 0 && (
        <Row icon={e.private ? <Lock size={17} /> : <CircleDashed size={17} />} label="Status">
          {status.join(' · ')}
        </Row>
      )}
      {tags.length > 0 && (
        <Row icon={<Tag size={17} />} label="Labels">
          <bdi>{tags.join(', ')}</bdi>
        </Row>
      )}
      {e.task && (
        <Row icon={<SquareCheck size={17} />} label="Linked task">
          <bdi>{e.task}</bdi>
        </Row>
      )}
    </div>
  )
}

/** The way back to the message or mail that the event was made from. */
function From({ source }: { source: EventSource }) {
  const chat = useStore((s) => (source.type === 'chat' ? s.chats[source.chat_id]?.title : ''))
  const mail = source.type === 'mail'
  return (
    <Row icon={mail ? <Mail size={17} /> : <MessageCircle size={17} />} label="Made from">
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          closeDialog()
          const s = useStore.getState()
          if (source.type === 'mail') s.openMailLink(`mail:${source.id}`)
          else void s.openMessage(source)
        }}
      >
        {mail ? 'A mail' : chat ? <bdi>{displayName(chat)}</bdi> : 'A chat'}
      </button>
    </Row>
  )
}

/** What something is, with its value at the end of the row. */
function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="cal-prop">
      {icon}
      <span className="cal-prop-name">{label}</span>
      <span className="cal-value">{children}</span>
    </div>
  )
}

function Line({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="cal-prop top">
      {icon}
      <p>{children}</p>
    </div>
  )
}
