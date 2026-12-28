import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Plus,
  SlidersHorizontal,
} from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { getClient } from '@/api/session'
import { Popover } from '@/components/Popover'
import { useCompactMail, usePhone } from '@/hooks/useNarrow'
import { useNow } from '@/hooks/useNow'
import { addDays, startOfDay } from '@/lib/time'
import {
  daysOf,
  monthKey,
  monthStart,
  movedBy,
  shownItems,
  spanOf,
  weekNumber,
  type CalendarView,
} from '@/lib/agenda'
import { calendarLookOf } from '@/lib/calendarLook'
import { mergeEvents, toAsk } from '@/lib/mergeEvents'
import { useHome } from '@/lib/home'
import { hasMod, isTypingTarget } from '@/lib/keys'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar, useCanConnect } from '@/store/calendar'
import { usePanels } from '@/store/calendarPanels'
import { Segmented } from '../settings-parts/kit'
import { CalendarOptions } from './CalendarOptions'
import { Calendars, MiniMonth } from './Calendars'
import { colorStyle } from './colors'
import { DayList } from './DayList'
import { HourGrid } from './HourGrid'
import { MergeQuestion } from './merge'
import { MonthGrid } from './MonthGrid'
import { NextUp } from './NextUp'
import { RequestsButton } from './Requests'
import { useCalendarLook } from './useLook'

const VIEWS: { value: CalendarView; label: string; key: string }[] = [
  { value: 'day', label: 'Day', key: 'd' },
  { value: 'week', label: 'Week', key: 'w' },
  { value: 'month', label: 'Month', key: 'm' },
  { value: 'list', label: 'List', key: 'l' },
]
/** The picture of a week for who has no calendar yet: color, day, first row and rows. */
const SKETCH: [color: string, day: number, from: number, rows: number][] = [
  ['#2563eb', 1, 2, 3],
  ['#d97706', 1, 7, 2],
  ['#0d9488', 2, 1, 2],
  ['#2563eb', 2, 5, 4],
  ['#db2777', 3, 3, 3],
  ['#2563eb', 4, 1, 3],
  ['#0d9488', 4, 6, 3],
  ['#d97706', 5, 4, 2],
]
/** The days after a month that can be on the page with it. */
const AHEAD = 70
const KEYS = Object.fromEntries(VIEWS.map((v) => [v.key, v.value]))

const month = new Intl.DateTimeFormat('en-GB', { month: 'long' })
const oneDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const long = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })

/** What the page is about, and the year or the week beside it. */
function titleFor(view: CalendarView, at: number, days: number[]): [main: string, side: string] {
  const [first, last] = [days[0]!, days.at(-1)!]
  const year = String(new Date(view === 'month' ? at : last).getFullYear())
  if (view === 'day') return [oneDay.format(at), year]
  if (view === 'month') return [month.format(at), year]
  const main =
    new Date(first).getMonth() === new Date(last).getMonth()
      ? long.formatRange(first, last)
      : `${short.format(first)} – ${short.format(last)}`
  return [main, view === 'week' ? `Week ${weekNumber(days)}` : year]
}

/** A new event on the day of the page: at the next whole hour today, at nine on another day. */
export function newEvent(day: number): void {
  const now = new Date()
  const start = new Date(day)
  start.setHours(startOfDay(day) === startOfDay(now.getTime()) ? now.getHours() + 1 : 9, 0, 0, 0)
  const { openDialog, prefs } = useStore.getState()
  openDialog({
    type: 'calendar-edit',
    start: {
      start: start.getTime(),
      end: start.getTime() + calendarLookOf(prefs).length * 60_000,
    },
  })
}

/** All calendars together. Atrium keeps a copy of everything, so going on shows at once. */
export function CalendarPage() {
  const phone = usePhone()
  const compact = useCompactMail()
  const side = usePanels((s) => s.side)
  const chosen = useCalendar((s) => s.view)
  const at = useCalendar((s) => s.at)
  const overview = useCalendar((s) => s.overview)
  const missing = useCalendar((s) => s.missing)
  const error = useCalendar((s) => s.error)
  const months = useCalendar((s) => s.months)
  const waiting = useCalendar((s) => s.waiting)
  const today = startOfDay(useNow())
  const view = chosen ?? (phone ? 'list' : 'week')
  const { go } = useCalendar.getState()
  const step = useCallback(
    (by: -1 | 1) =>
      useCalendar.getState().go(view === 'month' ? monthStart(at, by) : movedBy(view, at, by)),
    [view, at],
  )
  /** The day for a new event. In this month that is today, whatever week is on top. */
  const day = view === 'month' && monthKey(at) === monthKey(today) ? today : at

  const look = useCalendarLook()
  const days = useMemo(() => daysOf(view, at, look.week), [view, at, look.week])
  const body = useSlide(at, view)
  const from = days[0]!
  const to = addDays(days.at(-1)!, 1)
  // The month goes on below, and what is above it is there from the start: a week is as high as
  // what is in it, so what came in later would push the page away.
  const start = view === 'month' ? overview?.from : undefined
  const since = start ? Math.min(from, start) : from
  const until = view === 'month' ? addDays(to, AHEAD) : to
  const choices = useStore((s) => s.prefs.calendarMerged)
  const calendars = overview?.calendars
  const events = useMemo(
    () => mergeEvents(shownItems(months, waiting, calendars ?? [], since, until), choices),
    [months, waiting, calendars, since, until, choices],
  )
  const same = useMemo(() => {
    const seen = events.filter((e) => {
      const [begins, ends] = spanOf(e)
      return begins < to && ends >= from
    })
    return toAsk(seen, choices)
  }, [events, choices, from, to])
  useEffect(() => void useCalendar.getState().need(since, until), [since, until])

  // Who looks at the calendar wants what is in it now.
  const known = !!overview
  useEffect(() => {
    if (!known) return
    const look = (): void => {
      if (document.visibilityState === 'visible')
        void getClient()
          .calendar.refresh()
          .catch(() => undefined)
    }
    look()
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [known])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const s = useStore.getState()
      if (e.defaultPrevented || hasMod(e) || e.altKey || isTypingTarget(e.target)) return
      if (s.dialog || s.paletteOpen || s.lightbox) return
      const act = (): void => {
        if (e.key === 'ArrowLeft' || e.key === 'k') step(-1)
        else if (e.key === 'ArrowRight' || e.key === 'j') step(1)
        else if (view === 'month' && e.key === 'ArrowUp') step(-1)
        else if (view === 'month' && e.key === 'ArrowDown') step(1)
        else if (e.key === 't') go(Date.now())
        else if (e.key === 'n') newEvent(day)
        else if (KEYS[e.key]) go(at, KEYS[e.key])
        else return
        e.preventDefault()
      }
      act()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, at, go, step, day])

  if (!overview || overview.accounts.length === 0)
    return (
      <main className="page cal-page">
        <NoCalendar missing={missing} error={error} loading={!overview} />
      </main>
    )

  const outside = to <= overview.from || from >= overview.to
  const writable = overview.calendars.some((c) => !c.read_only)
  const [main, beside] = titleFor(view, at, days)
  const down = view === 'month'
  const [Earlier, Later] = down ? [ChevronUp, ChevronDown] : [ChevronLeft, ChevronRight]
  return (
    <main className="page cal-page" data-events={look.style}>
      {!compact && side && (
        <aside className="cal-side scroll" aria-label="Calendars">
          <MiniMonth
            at={at}
            days={days}
            today={today}
            first={look.week.first}
            onPick={(day) => go(day)}
          />
          <NextUp />
          <Calendars overview={overview} />
        </aside>
      )}
      <section className="cal-main" aria-label="Calendar">
        <header className="cal-head">
          <h1 aria-live="polite">
            {main} {(!phone || down) && <span>{beside}</span>}
          </h1>
          {phone ? (
            <>
              {/* The month scrolls with a finger, so it needs no arrows. */}
              {!down && (
                <div className="cal-nav">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Earlier"
                    onClick={() => step(-1)}
                  >
                    <ChevronLeft size={20} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Later"
                    onClick={() => step(1)}
                  >
                    <ChevronRight size={20} aria-hidden="true" />
                  </button>
                </div>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Today"
                onClick={() => go(Date.now())}
              >
                <span className="cal-today">{new Date(today).getDate()}</span>
              </button>
              <RequestsButton />
              <Popover
                label="Calendar"
                className="cal-options cal-pick"
                trigger={(t) => (
                  <button type="button" className="icon-btn" aria-label="View and calendars" {...t}>
                    <SlidersHorizontal size={19} aria-hidden="true" />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <div className="cal-views">
                      <Segmented
                        label="What to show"
                        value={view}
                        options={VIEWS}
                        onChange={(v) => {
                          go(at, v)
                          close()
                        }}
                      />
                    </div>
                    <Calendars overview={overview} close={close} />
                    <CalendarOptions stacked />
                  </>
                )}
              </Popover>
            </>
          ) : (
            <>
              <div className="cal-tools" role="group" aria-label="Calendars and requests">
                {compact ? (
                  <Popover
                    label="Calendars"
                    className="cal-pick"
                    trigger={(p) => (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Calendars"
                        title="Calendars"
                        {...p}
                      >
                        <CalendarDays size={18} aria-hidden="true" />
                      </button>
                    )}
                  >
                    {(close) => <Calendars overview={overview} close={close} />}
                  </Popover>
                ) : (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Calendars"
                    aria-pressed={side}
                    title={side ? 'Hide the calendars' : 'Show the calendars'}
                    onClick={() => usePanels.getState().setSide(!side)}
                  >
                    <CalendarDays size={18} aria-hidden="true" />
                  </button>
                )}
                <RequestsButton />
              </div>
              <div className="cal-nav">
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Earlier"
                  title={down ? 'Earlier  ↑' : 'Earlier  ←'}
                  onClick={() => step(-1)}
                >
                  <Earlier size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn"
                  title="Today  T"
                  onClick={() => go(Date.now())}
                >
                  Today
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Later"
                  title={down ? 'Later  ↓' : 'Later  →'}
                  onClick={() => step(1)}
                >
                  <Later size={18} aria-hidden="true" />
                </button>
              </div>
              <Popover
                label="What to show"
                trigger={(p) => (
                  <button type="button" className="btn cal-view" title="What to show" {...p}>
                    <span>{VIEWS.find((v) => v.value === view)?.label}</span>
                    <ChevronDown size={14} aria-hidden="true" />
                  </button>
                )}
              >
                {(close) =>
                  VIEWS.map(({ value, label, key }) => (
                    <button
                      key={value}
                      type="button"
                      className="menu-item"
                      aria-pressed={value === view}
                      onClick={() => {
                        close()
                        go(at, value)
                      }}
                    >
                      <span>{label}</span>
                      {value === view ? (
                        <Check size={14} className="menu-check" aria-hidden="true" />
                      ) : (
                        <span className="hint">{key.toUpperCase()}</span>
                      )}
                    </button>
                  ))
                }
              </Popover>
              <Popover
                label="How the calendar looks"
                className="cal-options"
                trigger={(p) => (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="How the calendar looks"
                    title="How the calendar looks"
                    {...p}
                  >
                    <SlidersHorizontal size={17} aria-hidden="true" />
                  </button>
                )}
              >
                {() => <CalendarOptions stacked />}
              </Popover>
            </>
          )}
          {writable && (
            <button
              type="button"
              className="btn primary cal-new"
              aria-label="New event"
              title="New event  N"
              onClick={() => newEvent(day)}
            >
              <Plus size={16} aria-hidden="true" /> <span>New event</span>
            </button>
          )}
        </header>
        {error && (
          <p className="cal-note" role="alert">
            {error}{' '}
            <button className="link-btn" onClick={() => void useCalendar.getState().load()}>
              Try again
            </button>
          </p>
        )}
        {outside && (
          <p className="cal-note">
            Atrium keeps your events from 3 months back to a year ahead. This is outside that time.
          </p>
        )}
        <MergeQuestion groups={same} />
        <div ref={body} className="cal-body">
          {view === 'month' ? (
            <MonthGrid at={at} today={today} events={events} look={look} />
          ) : view === 'list' ? (
            <DayList days={days} today={today} events={events} dimPast={look.dimPast} />
          ) : (
            <HourGrid days={days} today={today} events={events} writable={writable} look={look} />
          )}
        </div>
      </section>
    </main>
  )
}

/** Going on lets the page come from that side. What it shows is there at once, so nothing waits. */
function useSlide(at: number, view: CalendarView) {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef({ at, view })
  useLayoutEffect(() => {
    const old = before.current
    before.current = { at, view }
    if (old.at === at && old.view === view) return
    // The month scrolls there itself.
    if (old.view === view && view === 'month') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const by = old.view === view ? Math.sign(at - old.at) * 18 : 0
    ref.current?.animate(
      [
        { opacity: 0.35, transform: `translateX(${by}px)` },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    )
  }, [at, view])
  return ref
}

function NoCalendar(props: { missing: boolean; error: string | null; loading: boolean }) {
  const { missing, error, loading } = props
  const away = useHome((s) => isWebVersion && s.mail === 'away')
  const looking = useHome((s) => isWebVersion && s.mail === 'looking')
  const inCloud = useHome((s) => s.cloudCalendars)
  const canConnect = useCanConnect()
  if (error)
    return (
      <div className="empty">
        <h2>{error}</h2>
        <button className="btn" onClick={() => void useCalendar.getState().load()}>
          Try again
        </button>
      </div>
    )
  if (missing || (loading && away && !inCloud))
    return (
      <div className="empty">
        <CalendarDays size={28} aria-hidden="true" />
        <h2>Your calendars are on your computer</h2>
        <p>Turn it on with the newest Atrium open, and they show up here.</p>
      </div>
    )
  if (loading || looking) return <span className="spinner" role="status" aria-label="Loading" />
  return (
    <div className="empty cal-welcome">
      <div className="cal-sketch" aria-hidden="true">
        {SKETCH.map(([color, day, from, rows]) => (
          <i
            key={`${day} ${from}`}
            style={{
              ...colorStyle(color),
              gridColumn: day,
              gridRow: `${from} / span ${rows}`,
            }}
          />
        ))}
      </div>
      <h2>All your calendars in one place</h2>
      <p>
        {!canConnect
          ? 'Connect a calendar in Atrium on your computer: Settings, Accounts.'
          : isWebVersion
            ? 'Connect Google, iCloud or another calendar, and it works while your computers are off. Calendar by Infaris and Outlook you connect in the app on your computer.'
            : 'Sign in to Calendar by Infaris and everything you connected there comes along. Or connect Google, iCloud, Outlook or another calendar.'}
      </p>
      {canConnect && away && (
        <p>Are your calendars on a computer? Turn it on with Atrium open, and they show up here.</p>
      )}
      {canConnect && (
        <button
          className="btn primary"
          onClick={() => useStore.getState().openDialog({ type: 'calendar-add' })}
        >
          Connect a calendar
        </button>
      )}
    </div>
  )
}
