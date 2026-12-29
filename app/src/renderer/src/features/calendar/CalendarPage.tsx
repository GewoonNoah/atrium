import {
  CalendarClock,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Plus,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type PointerEvent,
  type RefObject,
} from 'react'
import { Tick } from '@/components/Tick'
import type { CalendarOverview } from '@/api/calendar'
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
import { mergeEvents, toAsk } from '@/lib/mergeEvents'
import { searchCalendar } from '@/lib/calendar'
import { useHome } from '@/lib/home'
import { isLed } from '@/lib/hotkeys'
import { hasMod, isTypingTarget } from '@/lib/keys'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { useCalendar, useCanConnect } from '@/store/calendar'
import { usePicked } from '@/store/calendarPicked'
import { usePanels } from '@/store/calendarPanels'
import { Segmented } from '../settings-parts/kit'
import { CalendarOptions } from './CalendarOptions'
import { Calendars, MiniMonth } from './Calendars'
import { colorStyle } from './colors'
import { DayList } from './DayList'
import { HourGrid } from './HourGrid'
import { MergeQuestion } from './merge'
import { MonthGrid } from './MonthGrid'
import { newEvent } from './newEvent'
import { openNextEvent } from './nextEvent'
import { NextUp } from './NextUp'
import { DragGhost, PickedBar } from './Picked'
import { RequestsButton } from './Requests'
import { useCalendarLook } from './useLook'
import { WeekStrip } from './WeekStrip'
import { YearGrid } from './YearGrid'

const VIEWS: { value: CalendarView; label: string; key: string }[] = [
  { value: 'day', label: 'Day', key: 'd' },
  { value: 'two', label: '2 days', key: '2' },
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
const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short' })
const oneDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })
const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const long = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' })

/** What the page is about, and the year or the week beside it. */
function titleFor(
  view: CalendarView,
  at: number,
  days: number[],
  phone: boolean,
): [main: string, side: string] {
  const [first, last] = [days[0]!, days.at(-1)!]
  // On a phone the days have their dates above them, so the month is enough.
  if (phone) return [month.format(at), String(new Date(at).getFullYear())]
  const year = String(new Date(view === 'month' ? at : last).getFullYear())
  if (view === 'day') return [oneDay.format(at), year]
  if (view === 'month') return [month.format(at), year]
  const main =
    new Date(first).getMonth() === new Date(last).getMonth()
      ? long.formatRange(first, last)
      : `${short.format(first)} – ${short.format(last)}`
  return [main, view === 'week' ? `Week ${weekNumber(days)}` : year]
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
  const view = chosen ?? (phone ? 'two' : 'week')
  const inYear = useCalendar((s) => s.year)
  const { go, showYear } = useCalendar.getState()
  const step = useCallback(
    (by: -1 | 1) =>
      useCalendar.getState().go(view === 'month' ? monthStart(at, by) : movedBy(view, at, by)),
    [view, at],
  )
  /** The day for a new event. In this month that is today, whatever week is on top. */
  const day = view === 'month' && monthKey(at) === monthKey(today) ? today : at

  const look = useCalendarLook()
  const days = useMemo(() => daysOf(view, at, look.week), [view, at, look.week])
  /** Where a finger took the page itself, so that it does not come from the side once more. */
  const panned = useRef<number | null>(null)
  const body = useSlide(at, view, panned)
  const pan = useCallback(
    (by: number) => {
      panned.current = addDays(at, by)
      useCalendar.getState().go(panned.current)
    },
    [at],
  )
  const hours = view === 'day' || view === 'two' || view === 'week'
  // A finger can pull the days beside these into view.
  const beside = phone && hours ? (view === 'week' ? 7 : days.length) : 0
  const from = days[0]!
  const to = addDays(days.at(-1)!, 1)
  // The month goes on below, and what is above it is there from the start: a week is as high as
  // what is in it, so what came in later would push the page away.
  const start = view === 'month' ? overview?.from : undefined
  const since = start ? Math.min(from, start) : addDays(from, -beside)
  const until = addDays(to, view === 'month' ? AHEAD : beside)
  const choices = useStore((s) => s.prefs.calendarMerged)
  const calendars = overview?.calendars
  const events = useMemo(
    () => mergeEvents(shownItems(months, waiting, calendars ?? [], since, until), choices),
    [months, waiting, calendars, since, until, choices],
  )
  // What was chosen is only about what is on the page.
  useEffect(() => usePicked.getState().keep(events), [events])
  useEffect(() => () => usePicked.getState().clear(), [])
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
      // After G a letter is about another page.
      if (isLed()) return
      if (s.dialog || s.paletteOpen || s.lightbox) return
      const act = (): void => {
        if (e.key === 'ArrowLeft' || e.key === 'k') step(-1)
        else if (e.key === 'ArrowRight' || e.key === 'j') step(1)
        else if (view === 'month' && e.key === 'ArrowUp') step(-1)
        else if (view === 'month' && e.key === 'ArrowDown') step(1)
        else if (e.key === 't') go(Date.now())
        else if (e.key === 'n') newEvent(day)
        else if (e.key === 'o') void openNextEvent()
        else if (e.key === 'b' && !compact) usePanels.getState().setSide(!side)
        else if (e.key === 'f') s.openDialog({ type: 'calendar-free' })
        else if (KEYS[e.key]) go(at, KEYS[e.key])
        else return
        e.preventDefault()
      }
      act()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [view, at, go, step, day, compact, side])

  if (!overview || overview.accounts.length === 0)
    return (
      <main className="page cal-page">
        <NoCalendar missing={missing} error={error} loading={!overview} />
      </main>
    )

  const writable = overview.calendars.some((c) => !c.read_only)
  if (phone && view === 'month' && inYear)
    return (
      <main className="page cal-page">
        <section className="cal-main" aria-label="Calendar">
          <YearGrid at={at} today={today} first={look.week.first} />
          <Dock
            today={today}
            overview={overview}
            onToday={() => showYear(Date.now())}
            onNew={writable ? () => newEvent(day) : undefined}
          />
        </section>
      </main>
    )

  const outside = to <= overview.from || from >= overview.to
  const [main, extra] = titleFor(view, at, days, phone)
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
          {phone && (
            <button
              type="button"
              className="icon-btn cal-round cal-back"
              aria-label={down ? 'Year' : 'Month'}
              onClick={() => (down ? showYear(at) : go(at, 'month'))}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
          )}
          <h1 aria-live="polite">
            {main} <span>{extra}</span>
          </h1>
          {phone ? (
            <Popover
              label="What to show"
              className="cal-options cal-pick"
              trigger={(t) => (
                <button
                  type="button"
                  className="icon-btn cal-round"
                  aria-label="What to show"
                  {...t}
                >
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
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      close()
                      useStore.getState().openDialog({ type: 'calendar-free' })
                    }}
                  >
                    <CalendarClock size={18} aria-hidden="true" /> <span>Find free time</span>
                  </button>
                  <CalendarOptions stacked />
                </>
              )}
            </Popover>
          ) : (
            <>
              <div className="cal-tools" role="group" aria-label="Calendar tools">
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
                    title={side ? 'Hide the calendars  B' : 'Show the calendars  B'}
                    onClick={() => usePanels.getState().setSide(!side)}
                  >
                    <CalendarDays size={18} aria-hidden="true" />
                  </button>
                )}
                <RequestsButton />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Find free time"
                  title="Find free time  F"
                  onClick={() => useStore.getState().openDialog({ type: 'calendar-free' })}
                >
                  <CalendarClock size={18} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Search the calendar"
                  title="Search the calendar  /"
                  onClick={searchCalendar}
                >
                  <Search size={18} aria-hidden="true" />
                </button>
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
                      <Tick />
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
          {writable && !phone && (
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
        {phone && (view === 'day' || view === 'two') && (
          <WeekStrip at={at} days={days} today={today} first={look.week.first} onGo={go} />
        )}
        <MergeQuestion groups={same} />
        <div ref={body} className="cal-body" onPointerDownCapture={besidePicked}>
          {view === 'month' ? (
            <MonthGrid at={at} today={today} events={events} look={look} />
          ) : view === 'list' ? (
            <DayList days={days} today={today} events={events} dimPast={look.dimPast} />
          ) : (
            <HourGrid
              days={days}
              today={today}
              events={events}
              writable={writable}
              look={look}
              onPan={phone ? pan : undefined}
            />
          )}
        </div>
        <PickedBar />
        <DragGhost />
        {phone && (
          <Dock
            today={today}
            overview={overview}
            onToday={() => go(Date.now())}
            onNew={writable ? () => newEvent(day) : undefined}
          />
        )}
      </section>
    </main>
  )
}

/** While events are chosen, a click beside them lets them go and makes no new event. */
function besidePicked(e: PointerEvent): void {
  const { events, clear } = usePicked.getState()
  const target = e.target as Element
  if (!events.length || e.button !== 0 || target.closest('button')) return
  if (!target.closest('[data-day]')) return
  e.stopPropagation()
  if (!e.shiftKey) clear()
}

/** The buttons of a phone, under the thumb: today, what is shown, requests, search and a new event. */
function Dock({
  today,
  overview,
  onToday,
  onNew,
}: {
  today: number
  overview: CalendarOverview
  onToday: () => void
  onNew?: () => void
}) {
  return (
    <div className="cal-dock" role="group" aria-label="Calendar">
      <button type="button" className="cal-dock-today" aria-label="Today" onClick={onToday}>
        <small>{weekday.format(today)}</small>
        <b>{new Date(today).getDate()}</b>
        <Tick />
      </button>
      <div className="cal-dock-bar">
        <Popover
          label="Calendars"
          className="cal-pick"
          trigger={(t) => (
            <button type="button" className="icon-btn" aria-label="Calendars" {...t}>
              <CalendarDays size={21} aria-hidden="true" />
            </button>
          )}
        >
          {(close) => <Calendars overview={overview} close={close} />}
        </Popover>
        <RequestsButton />
        <button
          type="button"
          className="icon-btn"
          aria-label="Search the calendar"
          onClick={searchCalendar}
        >
          <Search size={21} aria-hidden="true" />
        </button>
      </div>
      {onNew && (
        <button type="button" className="cal-dock-new" aria-label="New event" onClick={onNew}>
          <Plus size={24} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

/** Going on lets the page come from that side. What it shows is there at once, so nothing waits. */
function useSlide(at: number, view: CalendarView, panned: RefObject<number | null>) {
  const ref = useRef<HTMLDivElement>(null)
  const before = useRef({ at, view })
  useLayoutEffect(() => {
    const old = before.current
    before.current = { at, view }
    if (old.at === at && old.view === view) return
    const pulled = panned.current === at
    panned.current = null
    if (pulled && old.view === view) return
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
  }, [at, view, panned])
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
