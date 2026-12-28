import { useMemo, useState } from 'react'
import type { Calendar, CalendarDraft, CalendarItem, CalendarRepeat } from '@/api/calendar'
import { dayKey } from '@/lib/agenda'
import { dayOf } from '@/lib/invite'
import { addDays } from '@/lib/time'
import { useCalendar } from '@/store/calendar'
import { Buttons, closeDialog, Modal } from '../dialogs/kit'

const HOUR = 3_600_000
const LAST_KEY = 'atrium.calendarLast'

const pad = (n: number): string => String(n).padStart(2, '0')
const clock = (at: number): string => {
  const d = new Date(at)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** NaN while a field is empty, and while a year is being typed: that goes by way of the year 2. */
const moment = (day: string, time: string): number =>
  day >= '1900' ? new Date(`${day}T${time}`).getTime() : NaN

const REPEATS: { value: CalendarRepeat; label: string }[] = [
  { value: '', label: 'Does not repeat' },
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'Every week' },
  { value: 'month', label: 'Every month' },
  { value: 'year', label: 'Every year' },
]

/** The calendar that was used last, or else the main one. */
function firstCalendar(calendars: Calendar[], wanted?: string): string {
  const last = wanted ?? localStorage.getItem(LAST_KEY)
  return (
    (
      calendars.find((c) => c.id === last) ??
      calendars.find((c) => c.primary && c.visible) ??
      calendars.find((c) => c.visible) ??
      calendars[0]
    )?.id ?? ''
  )
}

export function EditEvent({
  event,
  start,
}: {
  event?: CalendarItem
  start?: Partial<CalendarDraft>
}) {
  const overview = useCalendar((s) => s.overview)
  const calendars = useMemo(() => overview?.calendars.filter((c) => !c.read_only) ?? [], [overview])
  const [from] = useState(() => {
    const own = { ...event, ...start }
    const first = own.day ? dayOf(own.day) + 9 * HOUR : (own.start ?? Date.now())
    const last = own.day ? dayOf(own.last_day || own.day) + 10 * HOUR : (own.end ?? first + HOUR)
    return { ...own, first, last }
  })
  const [title, setTitle] = useState(from.title ?? '')
  const [allDay, setAllDay] = useState(!!from.day)
  const [day, setDay] = useState(dayKey(from.first))
  const [time, setTime] = useState(clock(from.first))
  const [lastDay, setLastDay] = useState(dayKey(from.last))
  const [endTime, setEndTime] = useState(clock(from.last))
  const [calendarId, setCalendarId] = useState(
    () => event?.calendar_id ?? firstCalendar(calendars, start?.calendar_id),
  )
  const [repeat, setRepeat] = useState<CalendarRepeat>(start?.repeat ?? '')
  const [place, setPlace] = useState(from.place ?? '')
  const [link, setLink] = useState(from.link ?? '')
  const [notes, setNotes] = useState(from.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  /** The last start that was a real moment. */
  const [began, setBegan] = useState(() => moment(day, time))
  // An event that has no name can be changed without giving it one.
  const nameless = !!event && !event.title

  /** Another start takes the end along, so the event stays as long as it was. */
  const moveTo = (nextDay: string, nextTime: string): void => {
    setDay(nextDay)
    setTime(nextTime)
    const next = moment(nextDay, nextTime)
    if (Number.isNaN(next)) return
    setBegan(next)
    const end = moment(lastDay, endTime) + next - began
    if (Number.isNaN(end)) return
    setLastDay(dayKey(end))
    setEndTime(clock(end))
  }

  const submit = (): void => {
    if (!title.trim() && !nameless) return setError('Give the event a name')
    if (!calendarId) return setError('Choose a calendar')
    const begins = moment(day, allDay ? '00:00' : time)
    const ends = allDay ? addDays(moment(lastDay, '00:00'), 1) : moment(lastDay, endTime)
    if (Number.isNaN(begins) || Number.isNaN(ends)) return setError('Fill in when it is')
    if (ends < begins || (allDay && lastDay < day))
      return setError('The event ends before it starts')
    if (link.trim() && !/^https:\/\/[^\s/]+\.\S+$/i.test(link.trim()))
      return setError('The link has to start with https://')
    localStorage.setItem(LAST_KEY, calendarId)
    void useCalendar.getState().save(
      {
        calendar_id: calendarId,
        title: title.trim(),
        start: begins,
        end: ends,
        ...(allDay && { day, last_day: lastDay }),
        place: place.trim(),
        notes,
        link: link.trim(),
        ...(!event && { repeat }),
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      event,
    )
    closeDialog()
  }

  const groups = useMemo(() => {
    const out = new Map<string, Calendar[]>()
    for (const c of calendars) {
      const account = overview?.accounts.find((a) => a.id === c.account_id)
      const name = c.group || account?.email || account?.name || ''
      out.set(name, [...(out.get(name) ?? []), c])
    }
    return [...out]
  }, [calendars, overview])

  return (
    <Modal
      label={event ? 'Change event' : 'New event'}
      title={event ? 'Change event' : 'New event'}
      sub={
        event?.repeats
          ? 'This event repeats. You change only this time.'
          : event?.guests
            ? 'Other people are invited, and your calendar may tell them about a change.'
            : undefined
      }
      width={500}
      onClose={closeDialog}
      onSubmit={submit}
      error={error}
      foot={<Buttons onClose={closeDialog} label="Save" disabled={!title.trim() && !nameless} />}
    >
      <label className="mail-form-field">
        <span className="dlg-label">Name</span>
        <input
          className="input"
          data-autofocus
          value={title}
          maxLength={300}
          onChange={(e) => {
            setTitle(e.target.value)
            setError(null)
          }}
        />
      </label>
      <label className="dlg-check">
        <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} />
        <span>All day</span>
      </label>
      <div className="cal-when">
        <span className="dlg-label">Starts</span>
        <input
          className="input"
          type="date"
          aria-label="First day"
          value={day}
          onChange={(e) => moveTo(e.target.value, time)}
        />
        {!allDay && (
          <input
            className="input"
            type="time"
            aria-label="Start time"
            value={time}
            onChange={(e) => moveTo(day, e.target.value)}
          />
        )}
        <span className="dlg-label">Ends</span>
        <input
          className="input"
          type="date"
          aria-label="Last day"
          min={day}
          value={lastDay}
          onChange={(e) => setLastDay(e.target.value)}
        />
        {!allDay && (
          <input
            className="input"
            type="time"
            aria-label="End time"
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
          />
        )}
      </div>
      {!event && (
        <div className="cal-pair">
          <label className="mail-form-field">
            <span className="dlg-label">Calendar</span>
            <select
              className="input select"
              value={calendarId}
              onChange={(e) => setCalendarId(e.target.value)}
            >
              {groups.map(([name, list]) => (
                <optgroup key={name} label={name}>
                  {list.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <label className="mail-form-field">
            <span className="dlg-label">Repeats</span>
            <select
              className="input select"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value as CalendarRepeat)}
            >
              {REPEATS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      <label className="mail-form-field">
        <span className="dlg-label">Place</span>
        <input className="input" value={place} onChange={(e) => setPlace(e.target.value)} />
      </label>
      <label className="mail-form-field">
        <span className="dlg-label">Link to a meeting</span>
        <input
          className="input"
          type="url"
          value={link}
          placeholder="https://"
          spellCheck={false}
          onChange={(e) => setLink(e.target.value)}
        />
      </label>
      <label className="mail-form-field">
        <span className="dlg-label">Notes</span>
        <textarea
          className="input dlg-textarea"
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
      </label>
    </Modal>
  )
}
