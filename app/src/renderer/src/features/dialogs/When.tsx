import { CalendarClock, Clock, Sun } from 'lucide-react'
import { useMemo, useState } from 'react'
import { focusSubmit } from './kit'
import { dayDiff, formatClock, snoozePresets } from '@/lib/time'
import { parseWhen } from '@/lib/when'

const pad = (n: number): string => String(n).padStart(2, '0')

/** Value for <input type="datetime-local"> in local time. */
export function localInput(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })
const dateYear = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

/** "Today at 15:30", "Tomorrow at 09:00", "Monday at 09:00", "12 March at 09:00". */
export function describeWhen(ts: number, now: number): string {
  const days = -dayDiff(ts, now)
  const time = formatClock(ts)
  if (days <= 0) return `Today at ${time}`
  if (days === 1) return `Tomorrow at ${time}`
  if (days < 7) return `${weekday.format(ts)} at ${time}`
  const sameYear = new Date(ts).getFullYear() === new Date(now).getFullYear()
  return `${(sameYear ? date : dateYear).format(ts)} at ${time}`
}

const ICONS = { 'later-today': Clock, tomorrow: Sun, 'next-week': CalendarClock }

interface Props {
  value: number | null
  onChange: (at: number | null) => void
  /** Makes the presets act at once. What else a dialog asks then stands above them. */
  onCommit?: (at: number) => void
  autoFocusText?: boolean
}

/** Presets, free text such as "friday 9am", and a date and time field. */
export function WhenPicker({ value, onChange, onCommit, autoFocusText = true }: Props) {
  const [now] = useState(() => Date.now())
  const presets = useMemo(() => snoozePresets(now), [now])
  const [text, setText] = useState('')
  const typed = text.trim() !== ''
  const unclear = typed && value === null

  return (
    <div className="when">
      <div className="when-presets" role="group" aria-label="Quick choices">
        {presets.map((p, i) => {
          const Icon = ICONS[p.id]
          return (
            <button
              key={p.id}
              type="button"
              className="menu-item"
              data-autofocus={onCommit && !autoFocusText && i === 0 ? '' : undefined}
              aria-pressed={!typed && value === p.at}
              onClick={() => {
                setText('')
                onChange(p.at)
                onCommit?.(p.at)
                // So that Enter right after a choice confirms the dialog.
                if (!onCommit) focusSubmit()
              }}
            >
              <Icon size={16} /> {p.label}
              <span className="hint">{p.hint}</span>
            </button>
          )
        })}
      </div>
      <label className="when-field">
        <span>Or say when</span>
        <input
          className="input"
          data-autofocus={autoFocusText ? '' : undefined}
          value={text}
          spellCheck={false}
          placeholder="friday 9am, in 2 hours, 24 dec"
          aria-invalid={unclear}
          onChange={(e) => {
            setText(e.target.value)
            onChange(e.target.value.trim() ? parseWhen(e.target.value, Date.now()) : null)
          }}
        />
      </label>
      <label className="when-field">
        <span>Or pick a date and time</span>
        <input
          className="input"
          type="datetime-local"
          min={localInput(now)}
          value={!typed && value ? localInput(value) : ''}
          onChange={(e) => {
            setText('')
            const at = e.target.value ? new Date(e.target.value).getTime() : NaN
            onChange(Number.isFinite(at) && at > Date.now() ? at : null)
          }}
        />
      </label>
      <p className={`when-preview${unclear ? ' unclear' : ''}`} aria-live="polite">
        {unclear
          ? 'Not sure what that means. Try “friday 9am” or “in 2 hours”.'
          : value
            ? describeWhen(value, now)
            : 'Pick one of the choices above.'}
      </p>
    </div>
  )
}
