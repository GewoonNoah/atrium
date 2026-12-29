import type { Prefs } from '@/lib/prefs'
import { LENGTHS } from '@/lib/calendarLook'
import { ALERTS } from '@/lib/eventAlerts'
import { useStore } from '@/store'
import { updatePrefs } from '../customize/actions'
import { Row, Segmented, Switch } from '../settings-parts/kit'
import { forgetChoices } from './merge'

const LENGTH_NAMES: Record<(typeof LENGTHS)[number], string> = {
  15: '15 minutes',
  30: '30 minutes',
  45: '45 minutes',
  60: '1 hour',
  90: '1.5 hours',
  120: '2 hours',
}

const ALERT_NAMES: Record<(typeof ALERTS)[number], string> = {
  [-1]: 'Never',
  0: 'When it starts',
  5: '5 minutes before',
  10: '10 minutes before',
  15: '15 minutes before',
  30: '30 minutes before',
  60: '1 hour before',
}

/** How the calendar looks. The same in the calendar itself and in Settings; it shows at once. */
export function CalendarOptions({ stacked }: { stacked?: boolean }) {
  const prefs = useStore((s) => s.prefs)
  const set =
    <K extends keyof Prefs>(key: K) =>
    (value: Prefs[K]): void =>
      updatePrefs({ [key]: value })
  return (
    <>
      <Row id="calendar-style" title="Events" stacked={stacked}>
        <Segmented
          label="How events look"
          value={prefs.calendarStyle}
          options={[
            { value: 'soft', label: 'Tinted' },
            { value: 'solid', label: 'Solid' },
            { value: 'outline', label: 'Outline' },
          ]}
          onChange={set('calendarStyle')}
        />
      </Row>
      <Row id="calendar-hour" title="Height of an hour" stacked={stacked}>
        <Segmented
          label="Height of an hour"
          value={prefs.calendarHour}
          options={[
            { value: 'compact', label: 'Compact' },
            { value: 'normal', label: 'Normal' },
            { value: 'roomy', label: 'Roomy' },
          ]}
          onChange={set('calendarHour')}
        />
      </Row>
      <Row id="calendar-start" title="The week starts on" stacked={stacked}>
        <Segmented
          label="The week starts on"
          value={prefs.calendarWeekStart}
          options={[
            { value: 'monday', label: 'Monday' },
            { value: 'sunday', label: 'Sunday' },
            { value: 'saturday', label: 'Saturday' },
          ]}
          onChange={set('calendarWeekStart')}
        />
      </Row>
      <Row id="calendar-work" title="Working hours">
        <div className="quiet-hours">
          <input
            className="input"
            type="time"
            aria-label="Working hours from"
            value={prefs.calendarFrom}
            onChange={(e) => e.target.value && set('calendarFrom')(e.target.value)}
          />
          <span aria-hidden="true">–</span>
          <input
            className="input"
            type="time"
            aria-label="Working hours until"
            value={prefs.calendarTo}
            onChange={(e) => e.target.value && set('calendarTo')(e.target.value)}
          />
        </div>
      </Row>
      <Row id="calendar-length" title="A new event takes">
        <select
          className="input select"
          aria-label="A new event takes"
          value={prefs.calendarLength}
          onChange={(e) => set('calendarLength')(Number(e.target.value))}
        >
          {LENGTHS.map((n) => (
            <option key={n} value={n}>
              {LENGTH_NAMES[n]}
            </option>
          ))}
        </select>
      </Row>
      <Row id="calendar-alert" title="Tell me about an event">
        <select
          className="input select"
          aria-label="Tell me about an event"
          value={prefs.calendarAlert}
          onChange={(e) => set('calendarAlert')(Number(e.target.value))}
        >
          {ALERTS.map((n) => (
            <option key={n} value={n}>
              {ALERT_NAMES[n]}
            </option>
          ))}
        </select>
      </Row>
      <Switch
        id="calendar-weekends"
        title="Show weekends"
        checked={prefs.calendarWeekends}
        onChange={set('calendarWeekends')}
      />
      <Switch
        id="calendar-numbers"
        title="Show week numbers"
        checked={prefs.calendarWeekNumbers}
        onChange={set('calendarWeekNumbers')}
      />
      <Switch
        id="calendar-past"
        title="Fade what is over"
        checked={prefs.calendarDimPast}
        onChange={set('calendarDimPast')}
      />
      {Object.keys(prefs.calendarMerged).length > 0 && (
        <Row id="calendar-merged" title="Merged events">
          <button type="button" className="btn" onClick={forgetChoices}>
            Ask again
          </button>
        </Row>
      )}
    </>
  )
}
