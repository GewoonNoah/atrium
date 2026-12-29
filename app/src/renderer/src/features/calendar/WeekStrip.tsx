import { useRef } from 'react'
import { Tick } from '@/components/Tick'
import { usePan } from '@/hooks/usePan'
import { isWeekend, startOfWeek } from '@/lib/agenda'
import { addDays } from '@/lib/time'
import { Pages } from './Pages'

const letter = new Intl.DateTimeFormat('en-GB', { weekday: 'narrow' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })

/** The week above the hours on a phone, with a band around the days that are below it. */
export function WeekStrip({
  at,
  days,
  today,
  first,
  onGo,
}: {
  at: number
  days: number[]
  today: number
  first: number
  onGo: (day: number) => void
}) {
  const strip = useRef<HTMLDivElement>(null)
  usePan(strip, { on: true, stops: 1, onGo: (by) => onGo(addDays(at, by * 7)) })
  const begin = startOfWeek(at, first)
  const week = Array.from({ length: 7 }, (_, i) => addDays(begin, i))
  return (
    <div ref={strip} className="cal-strip" role="group" aria-label="Days of the week">
      <Pages days={week} by={7}>
        {(shown) =>
          shown.map((d) => (
            <button
              key={d}
              type="button"
              className={[
                isWeekend(d) && 'weekend',
                days.includes(d) && 'on',
                d === today && 'today',
              ]
                .filter(Boolean)
                .join(' ')}
              aria-label={full.format(d)}
              aria-current={d === today ? 'date' : undefined}
              aria-pressed={days.includes(d)}
              onClick={() => onGo(d)}
            >
              <span>{letter.format(d)}</span>
              <b>{new Date(d).getDate()}</b>
              <Tick />
            </button>
          ))
        }
      </Pages>
    </div>
  )
}
