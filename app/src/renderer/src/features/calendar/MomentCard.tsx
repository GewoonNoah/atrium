import { BellPlus, CalendarDays, CalendarPlus } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { getClient } from '@/api/session'
import { bridgeError } from '@/lib/ai'
import { dayKey, shownItems } from '@/lib/agenda'
import { canOpenEvent, openEvent } from '@/lib/calendar'
import type { EventSource } from '@/lib/eventSource'
import type { When } from '@/lib/facts'
import { mergeEvents } from '@/lib/mergeEvents'
import { addDays, formatClock, startOfDay } from '@/lib/time'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { Floating, type Anchor } from '../thread-parts/Floating'
import { useEventColor } from './colors'
import { dayText, timesOn, titleOf } from './text'

const HOUR = 3_600_000
/** Of a whole day the reminder comes in the morning, of a moment an hour before it. */
const reminderAt = (w: When): number => {
  const at = w.day ? new Date(w.at).setHours(9, 0, 0, 0) : w.at - HOUR
  return at > Date.now() ? at : w.at
}

const MOST = 4

/** What the moment is about: the text goes in the event, and the source is the way back to it. */
export interface MomentOf {
  title: string
  notes: string
  source: EventSource
}

export function planMoment(when: When, about: MomentOf): void {
  const days = when.day
    ? { first: dayKey(when.at), last: dayKey(addDays(when.until ?? addDays(when.at, 1), -1)) }
    : undefined
  openEvent(
    {
      title: about.title,
      notes: about.notes,
      start: when.at,
      end: when.day ? undefined : when.until,
      days,
    },
    about.source,
  ).catch((e: unknown) =>
    useStore
      .getState()
      .showToast(bridgeError(e, 'Could not open your calendar'), { tone: 'error' }),
  )
}

const whenText = (w: When): string => {
  const day = dayText(w.at)
  if (w.day) {
    const last = addDays(w.until ?? addDays(w.at, 1), -1)
    return last > w.at ? `${day} to ${dayText(last)}` : day
  }
  return w.until
    ? `${day}, ${formatClock(w.at)} to ${formatClock(w.until)}`
    : `${day}, ${formatClock(w.at)}`
}

/** What you can do with a date in a message or mail, and what you already have then. */
export function MomentCard({
  when,
  about,
  anchor,
  onClose,
}: {
  when: When
  about: MomentOf
  anchor: Anchor
  onClose: () => void
}) {
  const { source } = about
  const overview = useCalendar((s) => s.overview)
  const { openDialog, setView, showToast } = useStore.getState()
  const remind = async (): Promise<void> => {
    try {
      const message = await getClient().message(source.id)
      openDialog({ type: 'remind', message, at: reminderAt(when) })
    } catch (e) {
      showToast(bridgeError(e, 'Could not set the reminder. Try again.'), { tone: 'error' })
    }
  }
  return (
    <Floating anchor={anchor} label={whenText(when)} className="cal-moment" onClose={onClose}>
      <b className="cal-moment-when">{whenText(when)}</b>
      {overview && <Busy when={when} onClose={onClose} />}
      {canOpenEvent() && (
        <button
          type="button"
          className="menu-item"
          data-autofocus
          onClick={() => {
            onClose()
            planMoment(when, about)
          }}
        >
          <CalendarPlus size={15} aria-hidden="true" /> <span>Put in your calendar</span>
        </button>
      )}
      {source.type === 'chat' && (
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            onClose()
            void remind()
          }}
        >
          <BellPlus size={15} aria-hidden="true" /> <span>Remind me</span>
        </button>
      )}
      {overview && (
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            onClose()
            useCalendar.getState().go(when.at, 'day')
            setView('calendar')
          }}
        >
          <CalendarDays size={15} aria-hidden="true" /> <span>Show this day</span>
        </button>
      )}
    </Floating>
  )
}

function Busy({ when, onClose }: { when: When; onClose: () => void }) {
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  const choices = useStore((s) => s.prefs.calendarMerged)
  const colorOf = useEventColor()
  const day = startOfDay(when.at)
  useEffect(() => useCalendar.getState().peek(day), [day])
  const [from, to] = when.day
    ? [when.at, when.until ?? addDays(when.at, 1)]
    : [when.at, when.until ?? when.at + HOUR]
  const events = useMemo(
    () => mergeEvents(shownItems(months, waiting, calendars ?? [], from, to), choices),
    [months, waiting, calendars, choices, from, to],
  )
  if (events.length === 0)
    return (
      <p className="cal-moment-free">
        {when.day ? 'Nothing in your calendar yet.' : 'You have nothing at that time.'}
      </p>
    )
  return (
    <ul className="cal-moment-events" aria-label="In your calendar">
      {events.slice(0, MOST).map((e) => (
        <li key={e.id}>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onClose()
              useStore.getState().openDialog({ type: 'calendar-event', event: e })
            }}
          >
            <i className="cal-dot" style={colorOf(e)} aria-hidden="true" />
            <span className="truncate">
              <bdi>{titleOf(e)}</bdi>
            </span>
            <span className="hint">{timesOn(e, day)[0]}</span>
          </button>
        </li>
      ))}
      {events.length > MOST && (
        <li className="cal-moment-free">{`And ${events.length - MOST} more`}</li>
      )}
    </ul>
  )
}
