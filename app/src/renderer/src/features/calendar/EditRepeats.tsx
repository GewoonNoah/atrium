import { Repeat } from 'lucide-react'
import { Tick } from '@/components/Tick'
import type { CalendarProvider } from '@/api/calendar'
import { td } from '@/lib/i18n'
import { capital, dayOf, monthlyText, repeatText } from '@/lib/invite'
import {
  codeOf,
  monthlyOf,
  MOST_TIMES,
  ruleOf,
  weekFrom,
  type Every,
  type Monthly,
  type RepeatForm,
} from '@/lib/repeats'
import { addDays } from '@/lib/time'
import { Pick } from './Pick'

const EVERY: { value: Every; label: string }[] = [
  { value: '', label: 'Does not repeat' },
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'Every week' },
  { value: 'month', label: 'Every month' },
  { value: 'year', label: 'Every year' },
]

const UNITS = {
  day: ['day', 'days'],
  week: ['week', 'weeks'],
  month: ['month', 'months'],
  year: ['year', 'years'],
}

const ENDS: { value: RepeatForm['ends']; label: string }[] = [
  { value: 'never', label: 'Never' },
  { value: 'until', label: 'On a day' },
  { value: 'count', label: 'After a number of times' },
]

const letter = new Intl.DateTimeFormat('en-GB', { weekday: 'narrow' })
const full = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
/** 1 January 2023 was a Sunday. */
const sample = (code: string): number =>
  addDays(new Date(2023, 0, 1).getTime(), weekFrom(0).indexOf(code))

/** The rows that say how an event repeats, in the group with when it is. */
export function EditRepeats({
  form,
  day,
  week,
  series,
  simple,
  provider,
  onChange,
}: {
  form: RepeatForm
  /** The first day of the event. */
  day: string
  /** On which day a week begins, 0 for Sunday. */
  week: number
  /** It is about a whole series that is there already. */
  series: boolean
  /** Only whether it repeats: this Atrium does not know the rest yet. */
  simple: boolean
  provider?: CalendarProvider
  onChange: (change: Partial<RepeatForm>) => void
}) {
  const rule = day >= '1900' ? ruleOf(form, day) : null
  const own = day >= '1900' ? codeOf(day) : ''
  const known =
    !simple && form.every && form.every !== 'keep' && form.every !== 'other' ? form.every : null
  const number = (value: string): number => (value ? Math.trunc(Number(value)) : NaN)
  return (
    <>
      <label className="cal-prop">
        <span className="cal-prop-name">Repeats</span>
        <Pick value={form.every} onChange={(value) => onChange({ every: value as Every })}>
          {form.every === 'keep' && <option value="keep">As it does now</option>}
          {form.every === 'other' && <option value="other">In a way of its own</option>}
          {EVERY.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Pick>
      </label>
      {known && (
        <label className="cal-prop">
          <span className="cal-prop-name">Every</span>
          <input
            className="cal-chip cal-amount"
            type="number"
            inputMode="numeric"
            aria-label="Every how many"
            min={1}
            max={MOST_TIMES}
            value={Number.isNaN(form.interval) ? '' : form.interval}
            onChange={(e) => onChange({ interval: number(e.target.value) })}
          />
          <span className="cal-unit">{td(UNITS[known][form.interval === 1 ? 0 : 1]!)}</span>
        </label>
      )}
      {known === 'week' && (
        <div className="cal-prop cal-weekdays" role="group" aria-label="Days of the week">
          {weekFrom(week).map((code) => {
            const on = code === own || form.days.includes(code)
            return (
              <button
                key={code}
                type="button"
                aria-label={full.format(sample(code))}
                aria-pressed={on}
                disabled={code === own}
                onClick={() =>
                  onChange({
                    days: on ? form.days.filter((d) => d !== code) : [...form.days, code],
                  })
                }
              >
                {letter.format(sample(code))}
                <Tick />
              </button>
            )
          })}
        </div>
      )}
      {known === 'month' && own && (
        <label className="cal-prop">
          <span className="cal-prop-name">Which day</span>
          <Pick value={form.monthly} onChange={(value) => onChange({ monthly: value as Monthly })}>
            {monthlyOf(day).map((monthly) => (
              <option key={monthly} value={monthly}>
                {capital(monthlyText(ruleOf({ ...form, monthly }, day)!))}
              </option>
            ))}
          </Pick>
        </label>
      )}
      {!simple && form.every && form.every !== 'keep' && (
        <div className="cal-prop cal-stops">
          <span className="cal-prop-name">Stops</span>
          <Pick
            label="When it stops"
            value={form.ends}
            onChange={(value) => onChange({ ends: value as RepeatForm['ends'] })}
          >
            {ENDS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </Pick>
          {form.ends === 'until' && (
            <input
              className="cal-chip"
              type="date"
              aria-label="Last day on which it repeats"
              min={day}
              value={form.until}
              onChange={(e) => onChange({ until: e.target.value })}
            />
          )}
          {form.ends === 'count' && (
            <input
              className="cal-chip cal-amount"
              type="number"
              inputMode="numeric"
              aria-label="How many times"
              min={1}
              max={MOST_TIMES}
              value={Number.isNaN(form.count) ? '' : form.count}
              onChange={(e) => onChange({ count: number(e.target.value) })}
            />
          )}
        </div>
      )}
      {!simple && rule && rule.every !== 'other' && sound(form) && (
        <p className="cal-prop cal-rule" role="status">
          <Repeat size={15} aria-hidden="true" />
          <span>{`${repeatText(rule)}.`}</span>
        </p>
      )}
      {series && !form.every && (
        <p className="cal-prop cal-rule" role="status">
          Only this time stays. All other times go away.
        </p>
      )}
      {series && form.every && provider === 'microsoft' && (
        <p className="cal-prop cal-rule">
          With another time or other days, Outlook puts back what you changed or deleted in this
          series.
        </p>
      )}
    </>
  )
}

/** Whether every field has something in it, so that the words make sense. */
const sound = (form: RepeatForm): boolean =>
  form.interval >= 1 &&
  (form.ends !== 'until' || !Number.isNaN(dayOf(form.until))) &&
  (form.ends !== 'count' || form.count >= 1)
