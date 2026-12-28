import { MapPin, Video } from 'lucide-react'
import { useMemo } from 'react'
import { useNow } from '@/hooks/useNow'
import { isLong, shownItems } from '@/lib/agenda'
import { mergeEvents } from '@/lib/mergeEvents'
import { formatClock } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { useEventColor } from './colors'
import { titleOf, untilText } from './text'

const AHEAD = 12 * 3_600_000

/** What goes on now, or else what comes next in half a day. */
export function NextUp() {
  const now = useNow()
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  const choices = useStore((s) => s.prefs.calendarMerged)
  const colorOf = useEventColor()
  const next = useMemo(() => {
    const list = mergeEvents(
      shownItems(months, waiting, calendars ?? [], now, now + AHEAD),
      choices,
    ).filter((e) => !isLong(e) && e.end > now)
    // What starts in a moment matters more than what is going on.
    return list.find((e) => e.start > now && e.start - now < 15 * 60_000) ?? list[0]
  }, [months, waiting, calendars, choices, now])
  if (!next) return null
  const busy = next.start <= now
  return (
    <section
      className={`cal-next${busy ? ' busy' : ''}`}
      style={colorOf(next)}
      aria-label={busy ? 'Going on now' : 'Next event'}
    >
      <button
        type="button"
        onClick={() => useStore.getState().openDialog({ type: 'calendar-event', event: next })}
      >
        <b>
          <bdi>{titleOf(next)}</bdi>
        </b>
        <span>
          {busy
            ? `Now, until ${formatClock(next.end)}`
            : `${formatClock(next.start)}, ${untilText(next.start, now)}`}
        </span>
        {next.place && (
          <span className="truncate">
            <MapPin size={12} aria-hidden="true" /> <bdi>{next.place}</bdi>
          </span>
        )}
      </button>
      {busy && next.end > next.start && (
        <i
          className="cal-next-bar"
          style={{ width: `${((now - next.start) / (next.end - next.start)) * 100}%` }}
          aria-hidden="true"
        />
      )}
      {next.link && (
        <a className="btn" href={next.link} target="_blank" rel="noreferrer noopener">
          <Video size={15} aria-hidden="true" /> Join
        </a>
      )}
    </section>
  )
}
