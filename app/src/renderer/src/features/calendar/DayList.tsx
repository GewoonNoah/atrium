import type { CalendarItem } from '@/api/calendar'
import { isOn } from '@/lib/agenda'
import { dayDiff } from '@/lib/time'
import { MapPin, Repeat, Video } from 'lucide-react'
import { useNow } from '@/hooks/useNow'
import { useEventColor } from './colors'
import { clickEvent, dragToDay } from './drag'
import { MergedMark, useCalendarNames } from './merge'
import { useMarks } from './Picked'
import { timesOn, titleOf } from './text'

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const month = new Intl.DateTimeFormat('en-GB', { month: 'long' })

const nameOf = (day: number, today: number): string => {
  const ahead = -dayDiff(day, today)
  return ahead === 0 ? 'Today' : ahead === 1 ? 'Tomorrow' : weekday.format(day)
}

/** The days that have something, one under the other. */
export function DayList(props: {
  days: number[]
  today: number
  events: CalendarItem[]
  dimPast: boolean
}) {
  const { days, today, events, dimPast } = props
  const now = useNow()
  const names = useCalendarNames()
  const colorOf = useEventColor()
  const marksOf = useMarks()
  const full = days
    .map((day) => ({ day, list: events.filter((e) => isOn(e, day)) }))
    .filter((d) => d.list.length > 0)
  if (full.length === 0)
    return (
      <div className="empty">
        <h2>Nothing planned</h2>
        <p>There is nothing in your calendars in these days.</p>
      </div>
    )
  return (
    <div className="cal-agenda scroll">
      {full.map(({ day, list }) => (
        <section key={day} data-day={day}>
          <h2 className={day === today ? 'today' : ''}>
            <b>{new Date(day).getDate()}</b>
            <span>{nameOf(day, today)}</span>
            <small>{day === today ? weekday.format(day) : month.format(day)}</small>
          </h2>
          <ul>
            {list.map((e) => {
              const [first, then] = timesOn(e, day)
              return (
                <li key={e.id}>
                  <button
                    type="button"
                    className={`${dimPast && !e.day && e.end <= now ? 'past' : ''}${marksOf(e)}`}
                    style={colorOf(e)}
                    onPointerDown={(p) => dragToDay(p, e)}
                    onClick={(c) => clickEvent(c, e)}
                  >
                    <time>
                      {first}
                      {then && <span>{then}</span>}
                    </time>
                    <span className="cal-agenda-text">
                      <b className="truncate">
                        <bdi>{titleOf(e)}</bdi>
                      </b>
                      <span className="truncate">
                        {names(e)}
                        {e.place && (
                          <>
                            {' · '}
                            <MapPin size={11} aria-hidden="true" /> <bdi>{e.place}</bdi>
                          </>
                        )}
                      </span>
                    </span>
                    <MergedMark event={e} size={14} />
                    {e.repeats && <Repeat size={14} aria-label="Repeats" />}
                    {e.link && <Video size={15} aria-label="With a link to a meeting" />}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
