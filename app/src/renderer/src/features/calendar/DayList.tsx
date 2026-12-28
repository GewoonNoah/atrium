import type { CalendarItem } from '@/api/calendar'
import { isOn } from '@/lib/agenda'
import { dayDiff, formatClock } from '@/lib/time'
import { MapPin, Repeat, Video } from 'lucide-react'
import { useNow } from '@/hooks/useNow'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { titleOf } from './text'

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
  const calendars = useCalendar((s) => s.overview?.calendars)
  const colorOf = useEventColor()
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
        <section key={day}>
          <h2 className={day === today ? 'today' : ''}>
            <b>{new Date(day).getDate()}</b>
            <span>{nameOf(day, today)}</span>
            <small>{day === today ? weekday.format(day) : month.format(day)}</small>
          </h2>
          <ul>
            {list.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  className={dimPast && !e.day && e.end <= now ? 'past' : ''}
                  style={colorOf(e)}
                  onClick={() =>
                    useStore.getState().openDialog({ type: 'calendar-event', event: e })
                  }
                >
                  <time>
                    {e.day || e.start < day ? 'All day' : formatClock(e.start)}
                    {!e.day && e.end > e.start && e.start >= day && (
                      <span>{formatClock(e.end)}</span>
                    )}
                  </time>
                  <span className="cal-agenda-text">
                    <b className="truncate">
                      <bdi>{titleOf(e)}</bdi>
                    </b>
                    <span className="truncate">
                      {calendars?.find((c) => c.id === e.calendar_id)?.name}
                      {e.place && (
                        <>
                          {' · '}
                          <MapPin size={11} aria-hidden="true" /> <bdi>{e.place}</bdi>
                        </>
                      )}
                    </span>
                  </span>
                  {e.repeats && <Repeat size={14} aria-label="Repeats" />}
                  {e.link && <Video size={15} aria-label="With a link to a meeting" />}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
