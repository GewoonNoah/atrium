import { CalendarDays, MapPin, Repeat, Text, Users, Video } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { CalendarItem } from '@/api/calendar'
import { linkify } from '@/lib/links'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { closeDialog, Modal } from '../dialogs/kit'
import { spanOf } from '@/lib/agenda'
import { useNow } from '@/hooks/useNow'
import { useCalendarColor, useEventColor } from './colors'
import { eventWhen, titleOf, untilText } from './text'

const month = new Intl.DateTimeFormat('en-GB', { month: 'short' })

/** Everything about one event, and what you can do with it. */
export function EventDialog({ event: e }: { event: CalendarItem }) {
  const calendar = useCalendar((s) => s.overview?.calendars.find((c) => c.id === e.calendar_id))
  const color = useCalendarColor(calendar)
  const colorOf = useEventColor()
  const now = useNow()
  const [start, end] = spanOf(e)
  const until = e.day || end <= now ? '' : untilText(start, now)
  const [asking, setAsking] = useState(false)
  const guests = e.guests ?? 0
  const remove = (series: boolean): void => {
    useCalendar.getState().remove(e, series)
    closeDialog()
  }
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
          <button type="button" className="btn danger" onClick={() => setAsking(true)}>
            Delete
          </button>
        </span>
      )}
      <button type="button" className="btn" onClick={closeDialog}>
        Close
      </button>
      {e.can_edit && (
        <button
          type="button"
          className={`btn${e.link ? '' : ' primary'}`}
          onClick={() => useStore.getState().openDialog({ type: 'calendar-edit', event: e })}
        >
          Edit
        </button>
      )}
      {e.link && (
        <a className="btn primary" href={e.link} target="_blank" rel="noreferrer noopener">
          <Video size={15} aria-hidden="true" /> Join
        </a>
      )}
    </>
  )
  return (
    <Modal label={titleOf(e)} title={titleOf(e)} width={460} onClose={closeDialog} foot={foot}>
      <div className="cal-when-card" style={colorOf(e)}>
        <span className="cal-tile" aria-hidden="true">
          <small>{month.format(start)}</small>
          <b>{new Date(start).getDate()}</b>
        </span>
        <p>
          <span>{eventWhen(e)}</span>
          {until && <small>{until === 'now' ? 'Going on now' : until}</small>}
        </p>
      </div>
      <dl className="cal-details">
        {e.repeats && (
          <Detail icon={<Repeat size={16} aria-label="Repeats" />}>
            This event repeats. A change is only for this time.
          </Detail>
        )}
        {e.place && (
          <Detail icon={<MapPin size={16} aria-label="Place" />}>
            <bdi>{e.place}</bdi>
          </Detail>
        )}
        {guests > 0 && (
          <Detail icon={<Users size={16} aria-label="Guests" />}>
            {guests === 1 ? '1 person is invited' : `${guests} people are invited`}
          </Detail>
        )}
        {calendar && (
          <Detail icon={<CalendarDays size={16} color={color} aria-label="Calendar" />}>
            <bdi>{calendar.name}</bdi>
            {calendar.group && <span className="dlg-meta"> {calendar.group}</span>}
          </Detail>
        )}
        {e.notes && (
          <Detail icon={<Text size={16} aria-label="Notes" />}>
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
          </Detail>
        )}
      </dl>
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
            : 'Delete this event? It also goes from your calendar elsewhere.'}
        </p>
      )}
    </Modal>
  )
}

function Detail({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{icon}</dt>
      <dd>{children}</dd>
    </div>
  )
}
