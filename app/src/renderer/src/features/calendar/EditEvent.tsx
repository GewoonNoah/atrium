import { CalendarDays, MapPin, Sparkles, Text, TriangleAlert, Video } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Tick } from '@/components/Tick'
import type { Calendar, CalendarDraft, CalendarItem } from '@/api/calendar'
import { dayKey, shownItems } from '@/lib/agenda'
import { colorOfCalendar, colorOfEvent } from '@/lib/eventColor'
import { keepSource, sourceOf, type EventSource } from '@/lib/eventSource'
import { clashes } from '@/lib/freeTime'
import { dayOf } from '@/lib/invite'
import { copiesOf, mergeEvents } from '@/lib/mergeEvents'
import { formOf, moveForm, problemOf, ruleOf, type RepeatForm } from '@/lib/repeats'
import { addDays, startOfDay } from '@/lib/time'
import { readTyped } from '@/lib/typedEvent'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { placesFor } from '@/lib/calendarPlaces'
import { Buttons, closeDialog, Modal } from '../dialogs/kit'
import { Segmented } from '../settings-parts/kit'
import { colorStyle } from './colors'
import { EditRepeats } from './EditRepeats'
import { Pick } from './Pick'
import { eventWhen, titleOf } from './text'
import { useCalendarLook } from './useLook'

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
  source,
  series: started = false,
}: {
  event?: CalendarItem
  start?: Partial<CalendarDraft>
  source?: EventSource
  series?: boolean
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
  const [wanted, setWanted] = useState(
    () =>
      (event && (start?.calendar_id ?? event.calendar_id)) ??
      firstCalendar(calendars, start?.calendar_id),
  )
  const ownColors = useStore((s) => s.prefs.calendarColors)
  /** An older always-on Atrium only knows the simple ways to repeat, for a new event. */
  const canSeries = !!overview?.series
  const [series, setSeries] = useState(started)
  const places = useMemo(
    () => (event ? placesFor(event, calendars, overview?.accounts ?? [], series) : calendars),
    [event, calendars, overview, series],
  )
  /** One time can go to a calendar where the whole series cannot. */
  const calendarId = event && !places.some((c) => c.id === wanted) ? event.calendar_id : wanted
  const calendar = overview?.calendars.find((c) => c.id === calendarId)
  const [form, setForm] = useState<RepeatForm>(() => {
    const first = dayKey(from.first)
    // What was filled in before a problem with saving comes back.
    if (start?.repeat === 'never') return formOf(undefined, first)
    if (start?.rule) return formOf(start.rule, first)
    if (start?.repeat) return formOf({ every: start.repeat, interval: 1 }, first)
    return event
      ? moveForm(
          formOf(event.rule, dayKey(event.start), event.repeats),
          dayKey(event.start),
          first,
          true,
        )
      : formOf(undefined, first)
  })
  /** Whether somebody chose how it repeats. Otherwise a series goes on as it does. */
  const [chosen, setChosen] = useState(!!start?.rule || !!start?.repeat)
  /** This is about how the event repeats: a new one, the whole series, or one that could start to. */
  const repeating = event?.repeats ? series : !event || canSeries
  const [place, setPlace] = useState(from.place ?? '')
  const [link, setLink] = useState(from.link ?? '')
  const [notes, setNotes] = useState(from.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  /** The last start that was a real moment. */
  const [began, setBegan] = useState(() => moment(day, time))
  const look = useCalendarLook()
  /** What the name says about when it is. `off` is for who wants those words in the name. */
  const [typed, setTyped] = useState<ReturnType<typeof readTyped>>(null)
  const [off, setOff] = useState(false)
  const reads = !event && !source && !start?.title && !off
  // An event that has no name can be changed without giving it one.
  const nameless = !!event && !event.title

  /** Another start takes the end along, so the event stays as long as it was. */
  const moveTo = (nextDay: string, nextTime: string): void => {
    setDay(nextDay)
    setTime(nextTime)
    const next = moment(nextDay, nextTime)
    if (Number.isNaN(next)) return
    setForm(moveForm(form, dayKey(began), dayKey(next), !!event?.repeats))
    setBegan(next)
    const end = moment(lastDay, endTime) + next - began
    if (Number.isNaN(end)) return
    setLastDay(dayKey(end))
    setEndTime(clock(end))
  }

  const type = (text: string): void => {
    setTitle(text)
    setError(null)
    const found = reads ? readTyped(text, Date.now()) : null
    setTyped(found)
    if (!found) return
    const { when } = found
    if (
      when.at === typed?.when.at &&
      when.until === typed.when.until &&
      when.day === typed.when.day
    )
      return
    setAllDay(!!when.day)
    setForm(moveForm(form, dayKey(began), dayKey(when.at), false))
    const end = when.day
      ? addDays(when.until ?? addDays(when.at, 1), -1)
      : (when.until ?? when.at + look.length * 60_000)
    setDay(dayKey(when.at))
    setLastDay(dayKey(end))
    if (when.day) return setBegan(moment(dayKey(when.at), time))
    setTime(clock(when.at))
    setEndTime(clock(end))
    setBegan(when.at)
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
    const wrong = repeating && (chosen || !event) ? problemOf(form, day) : null
    if (wrong) return setError(wrong)
    const rule = ruleOf(form, day)
    // Only what somebody chose: a series that only goes to another day takes its own rule along.
    const again: Partial<CalendarDraft> =
      !repeating || !chosen
        ? {}
        : rule
          ? { ...(rule.every !== 'other' && { repeat: rule.every }), ...(canSeries && { rule }) }
          : event?.repeats && !form.every
            ? { repeat: 'never' }
            : {}
    localStorage.setItem(LAST_KEY, calendarId)
    const name = (typed?.title ?? title).trim()
    keepSource(source ?? (event && sourceOf(event)), { title: name, start: begins })
    void useCalendar.getState().save(
      {
        calendar_id: calendarId,
        title: name,
        start: begins,
        end: ends,
        ...(allDay && { day, last_day: lastDay }),
        place: place.trim() || (typed?.place ?? ''),
        notes,
        link: link.trim(),
        ...again,
        zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      event,
      !!event && (event.repeats ? series : !!again.rule),
    )
    closeDialog()
  }

  const groups = useMemo(() => {
    const out = new Map<string, Calendar[]>()
    for (const c of places) {
      const account = overview?.accounts.find((a) => a.id === c.account_id)
      const name = c.group || account?.email || account?.name || ''
      out.set(name, [...(out.get(name) ?? []), c])
    }
    return [...out]
  }, [places, overview])

  return (
    <Modal
      label={event ? 'Change event' : 'New event'}
      title={event ? 'Change event' : 'New event'}
      sub={
        event?.repeats && !canSeries
          ? 'This event repeats. You change only this time.'
          : event?.guests
            ? 'Other people are invited, and your calendar may tell them about a change.'
            : undefined
      }
      width={460}
      onClose={closeDialog}
      onSubmit={submit}
      error={error}
      foot={<Buttons onClose={closeDialog} label="Save" disabled={!title.trim() && !nameless} />}
    >
      {event?.repeats && canSeries && (
        <div className="cal-which">
          <Segmented
            label="What you change"
            value={series ? 'all' : 'one'}
            options={[
              { value: 'one', label: 'Only this time' },
              { value: 'all', label: 'The whole series' },
            ]}
            onChange={(value) => setSeries(value === 'all')}
          />
        </div>
      )}
      <div
        className="cal-lead"
        style={colorStyle(
          colorOfEvent(event?.calendar_id === calendarId ? event : undefined, calendar, ownColors),
        )}
      >
        <input
          className="cal-name"
          data-autofocus
          aria-label="Name"
          placeholder={reads ? 'Name, such as Lunch Friday 12:30' : 'Name'}
          value={title}
          maxLength={300}
          onChange={(e) => type(e.target.value)}
        />
        {typed && (
          <p className="cal-typed" role="status">
            <Sparkles size={14} aria-hidden="true" />
            <span>
              <bdi>{[typed.title, typed.place].filter(Boolean).join(' · ')}</bdi>
            </span>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOff(true)
                setTyped(null)
              }}
            >
              Keep the name as typed
            </button>
          </p>
        )}
        <div className="cal-group">
          <div className="cal-prop">
            <span className="cal-prop-name">Starts</span>
            <input
              className="cal-chip"
              type="date"
              aria-label="First day"
              value={day}
              onChange={(e) => moveTo(e.target.value, time)}
            />
            {!allDay && (
              <input
                className="cal-chip"
                type="time"
                aria-label="Start time"
                value={time}
                onChange={(e) => moveTo(day, e.target.value)}
              />
            )}
          </div>
          <div className="cal-prop">
            <span className="cal-prop-name">Ends</span>
            <input
              className="cal-chip"
              type="date"
              aria-label="Last day"
              min={day}
              value={lastDay}
              onChange={(e) => setLastDay(e.target.value)}
            />
            {!allDay && (
              <input
                className="cal-chip"
                type="time"
                aria-label="End time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
              />
            )}
          </div>
          <label className="cal-prop toggle">
            <span className="cal-prop-name">All day</span>
            <input
              type="checkbox"
              role="switch"
              checked={allDay}
              onChange={(e) => setAllDay(e.target.checked)}
            />
            <Tick />
          </label>
          {!allDay && (
            <Clashes start={moment(day, time)} end={moment(lastDay, endTime)} event={event} />
          )}
          {repeating && (
            <EditRepeats
              form={form}
              day={day}
              week={look.week.first}
              series={!!event?.repeats}
              simple={!canSeries}
              provider={overview?.accounts.find((a) => a.id === calendar?.account_id)?.provider}
              onChange={(change) => {
                setForm({ ...form, ...change })
                setChosen(true)
                setError(null)
              }}
            />
          )}
        </div>
      </div>
      <div className="cal-group">
        <label className="cal-prop">
          <MapPin size={17} aria-hidden="true" />
          <input
            className="cal-field"
            aria-label="Place"
            placeholder="Place"
            value={place}
            onChange={(e) => setPlace(e.target.value)}
          />
        </label>
        <label className="cal-prop">
          <Video size={17} aria-hidden="true" />
          <input
            className="cal-field"
            type="url"
            aria-label="Link to a meeting"
            placeholder="Link to a meeting"
            value={link}
            spellCheck={false}
            onChange={(e) => {
              setLink(e.target.value)
              setError(null)
            }}
          />
        </label>
      </div>
      {/* A merged event is in more than one, and each copy stays where it is. */}
      {!event?.merged && (
        <div className="cal-group">
          <label className="cal-prop">
            <CalendarDays size={17} aria-hidden="true" />
            <span className="cal-prop-name">Calendar</span>
            <i
              className="cal-dot"
              style={colorStyle(colorOfCalendar(calendar, ownColors))}
              aria-hidden="true"
            />
            <Pick
              value={calendarId}
              onChange={(id) => {
                setWanted(id)
                setError(null)
              }}
              disabled={places.length < 2}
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
            </Pick>
          </label>
          {event && places.length < 2 && calendars.length > 1 && (
            <p className="cal-more">
              {event.guests
                ? 'An event with guests stays in its calendar.'
                : 'A whole series stays in its calendar.'}
            </p>
          )}
        </div>
      )}
      <div className="cal-group">
        <label className="cal-prop top">
          <Text size={17} aria-hidden="true" />
          <textarea
            className="cal-field"
            aria-label="Notes"
            placeholder="Notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
      </div>
    </Modal>
  )
}

/** What else you have at that time, before it is too late to choose another one. */
function Clashes({ start, end, event }: { start: number; end: number; event?: CalendarItem }) {
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  const choices = useStore((s) => s.prefs.calendarMerged)
  const day = Number.isNaN(start) ? null : startOfDay(start)
  useEffect(() => {
    if (day !== null) useCalendar.getState().peek(day)
  }, [day])
  const found = useMemo(() => {
    if (!(end > start)) return []
    const own = new Set(event ? copiesOf(event).map((e) => e.id) : [])
    return clashes(
      mergeEvents(shownItems(months, waiting, calendars ?? [], start, end), choices),
      { start, end },
      own,
    )
  }, [months, waiting, calendars, choices, start, end, event])
  if (found.length === 0) return null
  const more = found.length - 2
  return (
    <div className="cal-prop top cal-clash" role="status">
      <TriangleAlert size={16} aria-hidden="true" />
      <div>
        <span>You already have something then</span>
        {found.slice(0, 2).map((e) => (
          <small key={e.id}>
            <bdi>{titleOf(e)}</bdi> · {eventWhen(e)}
          </small>
        ))}
        {more > 0 && <small>{`And ${more} more`}</small>}
      </div>
    </div>
  )
}
