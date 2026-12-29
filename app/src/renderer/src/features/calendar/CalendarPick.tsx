import { CalendarDays, Check, ChevronsUpDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Calendar } from '@/api/calendar'
import { Tick } from '@/components/Tick'
import { colorOfCalendar } from '@/lib/eventColor'
import { useStore } from '@/store'
import { Floating } from '../thread-parts/Floating'
import { colorStyle } from './colors'

interface Props {
  /** The one it is in now. It does not have to be in the groups. */
  calendar?: Calendar
  /** The calendars to choose from, by the name of their account. */
  groups: [name: string, calendars: Calendar[]][]
  onChange: (id: string) => void
  disabled?: boolean
}

function Dot({ calendar }: { calendar?: Calendar }) {
  const own = useStore((s) => s.prefs.calendarColors)
  return (
    <i className="cal-dot" style={colorStyle(colorOfCalendar(calendar, own))} aria-hidden="true" />
  )
}

/** The row with the calendar of an event. Its own menu, because a select cannot show colors. */
export function CalendarPick({ calendar, groups, onChange, disabled }: Props) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const row = (
    <>
      <CalendarDays size={17} aria-hidden="true" />
      <span className="cal-prop-name">Calendar</span>
      <span className="cal-value">
        <Dot calendar={calendar} />
        <bdi className="truncate">{calendar?.name}</bdi>
      </span>
    </>
  )
  if (disabled) return <div className="cal-prop">{row}</div>
  return (
    <>
      <button
        type="button"
        className="cal-prop"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        {row}
        <ChevronsUpDown size={14} aria-hidden="true" />
      </button>
      {anchor && (
        <Floating
          anchor={{ el: anchor }}
          label="Choose a calendar"
          className="float-menu cal-picker"
          align="end"
          onClose={() => setAnchor(null)}
        >
          <Choices
            chosen={calendar?.id}
            groups={groups}
            onPick={(id) => {
              setAnchor(null)
              onChange(id)
            }}
          />
        </Floating>
      )}
    </>
  )
}

function Choices({
  chosen,
  groups,
  onPick,
}: {
  chosen?: string
  groups: Props['groups']
  onPick: (id: string) => void
}) {
  const current = useRef<HTMLButtonElement>(null)
  // In a long list the chosen one can be out of sight.
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return groups.map(([name, calendars]) => (
    <div key={name} role="group" aria-label={name || undefined}>
      {name && (
        <div className="menu-title" aria-hidden="true">
          <bdi>{name}</bdi>
        </div>
      )}
      {calendars.map((c) => {
        const on = c.id === chosen
        return (
          <button
            key={c.id}
            ref={on ? current : undefined}
            type="button"
            className="menu-item"
            aria-pressed={on}
            data-autofocus={on || undefined}
            onClick={() => onPick(c.id)}
          >
            <Dot calendar={c} />
            <bdi className="truncate">{c.name}</bdi>
            {on && <Check size={16} className="menu-check" aria-hidden="true" />}
            <Tick />
          </button>
        )
      })}
    </div>
  ))
}
