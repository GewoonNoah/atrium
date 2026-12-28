import { ChevronLeft, ChevronRight, Palette, Plus, RotateCcw } from 'lucide-react'
import { useEffect, useId, useMemo, useState } from 'react'
import type { Calendar, CalendarAccount, CalendarOverview } from '@/api/calendar'
import { dayKey, daysOf, isOn, monthKey, movedBy } from '@/lib/agenda'
import { useStore } from '@/store'
import { canSignInHere, useCalendar, useCanConnect } from '@/store/calendar'
import { usePanels } from '@/store/calendarPanels'
import { updatePrefs } from '../customize/actions'
import { CALENDAR_COLORS, colorStyle, useCalendarColor } from './colors'

const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' })
const letter = new Intl.DateTimeFormat('en-GB', { weekday: 'narrow' })
const full = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** A small month to go to a day. */
export function MiniMonth(props: {
  at: number
  /** The days on the page. */
  days: number[]
  today: number
  /** The day a week starts on. */
  first: number
  onPick: (day: number) => void
}) {
  const { at, days, today, first, onPick } = props
  // It goes along with the page, until somebody leafs in it.
  const [own, setOwn] = useState<{ for: number; at: number } | null>(null)
  const shown = own?.for === at ? own.at : at
  const grid = daysOf('month', shown, { first, weekends: true })
  const events = useCalendar((s) => s.months[monthKey(shown)])
  const calendars = useCalendar((s) => s.overview?.calendars)
  const missing = !events && !!calendars
  useEffect(() => {
    if (missing) useCalendar.getState().peek(shown)
  }, [missing, shown])
  const busy = useMemo(() => {
    const seen = new Set(calendars?.filter((c) => c.visible).map((c) => c.id))
    const list = events?.filter((e) => seen.has(e.calendar_id)) ?? []
    return new Set(
      daysOf('month', shown, { first, weekends: true }).filter((d) => list.some((e) => isOn(e, d))),
    )
  }, [events, calendars, shown, first])
  const on = new Set(days.length < 28 ? days : [])
  const leaf = (by: -1 | 1): void => setOwn({ for: at, at: movedBy('month', shown, by) })
  return (
    <div className="cal-mini">
      <header>
        <b>{month.format(shown)}</b>
        <button className="icon-btn small" aria-label="Month before" onClick={() => leaf(-1)}>
          <ChevronLeft size={15} aria-hidden="true" />
        </button>
        <button className="icon-btn small" aria-label="Month after" onClick={() => leaf(1)}>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="cal-mini-days">
        {grid.slice(0, 7).map((d) => (
          <span key={d} aria-hidden="true">
            {letter.format(d)}
          </span>
        ))}
        {grid.map((d) => (
          <button
            key={d}
            type="button"
            className={[
              dayKey(d).slice(0, 7) !== dayKey(shown).slice(0, 7) && 'other',
              on.has(d) && 'on',
              d === today && 'today',
              busy.has(d) && 'busy',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label={full.format(d)}
            aria-current={d === today ? 'date' : undefined}
            onClick={() => onPick(d)}
          >
            {new Date(d).getDate()}
          </button>
        ))}
      </div>
    </div>
  )
}

function CalendarRow({ calendar: c }: { calendar: Calendar }) {
  const [picking, setPicking] = useState(false)
  const color = useCalendarColor(c)
  const own = useStore((s) => s.prefs.calendarColors)
  const choose = (next: string | null): void => {
    const { [c.id]: _old, ...rest } = own
    updatePrefs({ calendarColors: next ? { ...rest, [c.id]: next } : rest })
    setPicking(false)
  }
  return (
    <div className="cal-row" style={colorStyle(color)}>
      <label title={c.name}>
        <input
          type="checkbox"
          checked={c.visible}
          onChange={(e) => void useCalendar.getState().toggle(c.id, e.target.checked)}
        />
        <span className="truncate">
          <bdi>{c.name}</bdi>
        </span>
      </label>
      <button
        type="button"
        className="icon-btn small"
        aria-label={`Colour of ${c.name}`}
        title="Colour"
        aria-expanded={picking}
        onClick={() => setPicking(!picking)}
      >
        <Palette size={14} aria-hidden="true" />
      </button>
      {picking && (
        <div className="cal-colors" role="group" aria-label={`Colour of ${c.name}`}>
          {CALENDAR_COLORS.map((o) => (
            <button
              key={o.color}
              type="button"
              style={{ background: o.color }}
              aria-label={o.name}
              title={o.name}
              aria-pressed={o.color === color?.toLowerCase()}
              onClick={() => choose(o.color)}
            />
          ))}
          {c.id in own && (
            <button type="button" className="link-btn" onClick={() => choose(null)}>
              <RotateCcw size={12} aria-hidden="true" /> Back to the original
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** The calendars from one place, under a name that folds them in. */
function CalendarGroup({ name, calendars }: { name: string; calendars: Calendar[] }) {
  const id = calendars[0]!.id
  const list = useId()
  const folded = usePanels((s) => s.folded.includes(id))
  const shown = calendars.filter((c) => c.visible).length
  return (
    <section className="cal-group">
      <button
        type="button"
        className="cal-group-name"
        aria-expanded={!folded}
        aria-controls={list}
        title={name}
        onClick={() => usePanels.getState().fold(id, !folded)}
      >
        <ChevronRight size={13} aria-hidden="true" />
        <bdi className="truncate">{name}</bdi>
        {folded && <small>{`${shown} of ${calendars.length}`}</small>}
      </button>
      <div id={list} role="group" aria-label={name} hidden={folded}>
        {calendars.map((c) => (
          <CalendarRow key={c.id} calendar={c} />
        ))}
      </div>
    </section>
  )
}

/** Which calendars there are, by where they come from, and which of them show. */
export function Calendars(props: {
  overview: CalendarOverview
  /** Closes the menu that they are in. A dialog would open behind it on a phone. */
  close?: () => void
}) {
  const { overview, close } = props
  const groups = useMemo(() => {
    const out: { key: string; name: string; calendars: Calendar[] }[] = []
    for (const account of overview.accounts)
      for (const c of overview.calendars.filter((c) => c.account_id === account.id)) {
        const name = c.group || account.email || account.name
        const key = `${account.id} ${name}`
        const group = out.find((g) => g.key === key)
        if (group) group.calendars.push(c)
        else out.push({ key, name, calendars: [c] })
      }
    return out
  }, [overview])
  const { openDialog, openSettings } = useStore.getState()
  const canConnect = useCanConnect()
  const connect = (account?: CalendarAccount): void => {
    close?.()
    openDialog({ type: 'calendar-add', account })
  }
  const signIn = overview.accounts.filter((a) => a.state === 'needs_sign_in')
  return (
    <div className="cal-list">
      {signIn.map((account) => (
        <div key={account.id} className="cal-problem" role="alert">
          <span>{`${account.name} wants you to sign in again.`}</span>
          {canConnect && canSignInHere(account.provider) && (
            <button className="link-btn" onClick={() => connect(account)}>
              Sign in
            </button>
          )}
        </div>
      ))}
      {groups.map((g) => (
        <CalendarGroup key={g.key} name={g.name} calendars={g.calendars} />
      ))}
      {canConnect && (
        <div className="cal-list-foot">
          <button className="link-btn" onClick={() => connect()}>
            <Plus size={14} aria-hidden="true" /> Connect a calendar
          </button>
          <button className="link-btn" onClick={() => openSettings('accounts', 'add-calendar')}>
            Manage
          </button>
        </div>
      )}
    </div>
  )
}
