import { useEffect, useMemo, useState } from 'react'
import { Tick } from '@/components/Tick'
import { shownItems } from '@/lib/agenda'
import { freeTime, type Free } from '@/lib/freeTime'
import { addDays, formatClock, startOfDay } from '@/lib/time'
import { useNow } from '@/hooks/useNow'
import { useStore } from '@/store'
import { canWrite, useCalendar } from '@/store/calendar'
import { closeDialog, Modal } from '../dialogs/kit'
import { copyText } from '../messageActions'
import { Row, Segmented } from '../settings-parts/kit'
import { dayText } from './text'
import { useCalendarLook } from './useLook'

const LENGTHS = [
  { value: '30', label: '30 min' },
  { value: '60', label: '1 hour' },
  { value: '120', label: '2 hours' },
]
const PERIODS = [
  { value: '7', label: '7 days' },
  { value: '14', label: '14 days' },
  { value: '30', label: '30 days' },
]
const NINE_TO_FIVE: [number, number] = [9 * 60, 17 * 60]

const times = ({ start, end }: Free): string => `${formatClock(start)} – ${formatClock(end)}`

/** The times in which there is nothing yet, to send to somebody or to plan something in. */
export function FreeTimeDialog() {
  const look = useCalendarLook()
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const calendars = useCalendar((s) => s.overview?.calendars)
  const now = useNow()
  const today = startOfDay(now)
  const [length, setLength] = useState('60')
  const [period, setPeriod] = useState('7')
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set())
  const until = addDays(today, Number(period))
  useEffect(() => {
    useCalendar.getState().peek(today)
    useCalendar.getState().peek(until)
  }, [today, until])

  const days = useMemo(
    () =>
      freeTime(shownItems(months, waiting, calendars ?? [], today, until), {
        from: today,
        days: Number(period),
        work: look.work ?? NINE_TO_FIVE,
        length: Number(length),
        weekends: false,
        now,
      }),
    [months, waiting, calendars, today, until, period, length, look.work, now],
  )
  const all = days.flatMap((d) => d.free)
  const picked = all.filter((f) => chosen.has(f.start))
  const sent = picked.length > 0 ? picked : all
  const text = [
    'I am free at these times:',
    ...sent.map((f) => `- ${dayText(f.start)}, ${times(f)}`),
  ].join('\n')
  const toggle = (start: number): void => {
    const next = new Set(chosen)
    if (!next.delete(start)) next.add(start)
    setChosen(next)
  }
  const only = picked.length === 1 ? picked[0] : undefined

  return (
    <Modal
      label="Find free time"
      title="Find free time"
      sub="In your working hours, in the calendars that you see. Choose the times to send, or send them all."
      width={480}
      onClose={closeDialog}
      foot={
        <>
          {only && canWrite() && (
            <span className="dlg-extra">
              <button
                type="button"
                className="btn"
                onClick={() =>
                  useStore.getState().openDialog({
                    type: 'calendar-edit',
                    start: { start: only.start, end: only.start + Number(length) * 60_000 },
                  })
                }
              >
                New event
              </button>
            </span>
          )}
          <button
            type="button"
            className="btn"
            disabled={all.length === 0}
            onClick={() => {
              copyText(text)
              closeDialog()
            }}
          >
            Copy
            <Tick />
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={all.length === 0}
            onClick={() => useStore.getState().openDialog({ type: 'mail-share', share: { text } })}
          >
            Send to a chat…
          </button>
        </>
      }
    >
      <div className="cal-group cal-free-ask">
        <Row title="At least">
          <Segmented label="At least" value={length} options={LENGTHS} onChange={setLength} />
        </Row>
        <Row title="In the next">
          <Segmented label="In the next" value={period} options={PERIODS} onChange={setPeriod} />
        </Row>
      </div>
      {days.length === 0 && <p className="dlg-meta">There is no free time this long.</p>}
      {days.map(({ day, free }) => (
        <section key={day} className="cal-free">
          <h3>{dayText(day)}</h3>
          <div className="chips-row">
            {free.map((f) => (
              <button
                key={f.start}
                type="button"
                className="chip"
                aria-pressed={chosen.has(f.start)}
                onClick={() => toggle(f.start)}
              >
                {times(f)}
                <Tick />
              </button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  )
}
