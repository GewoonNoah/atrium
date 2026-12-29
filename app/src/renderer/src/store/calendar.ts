import { create } from 'zustand'
import {
  ownZone,
  type CalendarDraft,
  type CalendarItem,
  type CalendarOverview,
  type CalendarProvider,
} from '@/api/calendar'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import { CALENDAR_VIEWS, monthKey, monthsOf, monthSpan, type CalendarView } from '@/lib/agenda'
import { td } from '@/lib/i18n'
import { copiesOf, draftForCopy } from '@/lib/mergeEvents'
import { addDays, startOfDay } from '@/lib/time'
import { isWebVersion } from '@/lib/web'
import { useStore } from '.'

/**
 * The calendars. The core keeps a copy of everything, so a month is read in a few milliseconds;
 * the months around it are read before somebody goes there. A change shows at once, also while the
 * server of the calendar still has to say yes.
 */
interface CalendarState {
  overview: CalendarOverview | null
  /** This Atrium has no calendars: it is from before they were there. */
  missing: boolean
  error: string | null
  /** The events per month, "2026-12". */
  months: Record<string, CalendarItem[]>
  /** Changes that are on their way; null is an event that goes away. */
  waiting: Record<string, CalendarItem | null>
  view: CalendarView | null
  /** The day that the page is about. */
  at: number
  /** Goes up when somebody goes to a day, and not when they scroll past it. */
  jump: number
  /** A phone shows the whole year, from which you go to a month. */
  year: boolean

  load(): Promise<void>
  /** Makes sure that this time is there, and then what is around it. */
  need(from: number, to: number): Promise<void>
  /** Reads the month of this day when it is not there. The page stays about what it was. */
  peek(at: number): void
  /** Something is different in the core. */
  changed(): void
  go(at: number, view?: CalendarView): void
  /** Opens the year of this day. Going anywhere else closes it. */
  showYear(at: number): void
  /** The month was scrolled to this day. */
  passed(at: number): void
  toggle(ids: readonly string[], visible: boolean): Promise<void>
  /**
   * Gives whether it was saved. A merged event changes in every calendar that allows it. With `series`
   * every time of an event that repeats changes, or the event starts to repeat. It shows at once, and
   * goes to the calendar once `after` is done.
   */
  save(
    draft: CalendarDraft,
    event?: CalendarItem,
    series?: boolean,
    after?: Promise<unknown>,
  ): Promise<boolean>
  remove(event: CalendarItem, series: boolean): void
}

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof ApiError && !/ failed \(\d{3}\)$/.test(error.message)
    ? td(error.message)
    : fallback

const VIEW_KEY = 'atrium.calendarView'
const storedView = (): CalendarView | null => {
  const v = globalThis.localStorage?.getItem(VIEW_KEY)
  return CALENDAR_VIEWS.find((known) => known === v) ?? null
}

/** The months that are being read. An older answer that comes after a newer one does not count. */
const asked = new Map<string, number>()
let asks = 0
let timer: ReturnType<typeof setTimeout> | undefined
let last: [from: number, to: number] | null = null
/** Months that may have changed while nobody looked. They show as they were until somebody goes there. */
const stale = new Set<string>()
/** The months that were peeked at last, which are on the screen beside the page. */
let glances: string[] = []
const GLANCES = 3
/** The most months in one question; the core gives at most two years. */
const AT_ONCE = 12
/** Once is enough: two devices in other time zones would otherwise go on correcting each other. */
let toldZone = false
/** The last change per event. The next one waits for it, because it goes on with what that one left. */
const queue = new Map<string, Promise<boolean>>()

const itemOf = (
  draft: CalendarDraft,
  id: string,
  from?: CalendarItem,
  series = false,
): CalendarItem => ({
  ...from,
  color: from?.calendar_id === draft.calendar_id ? from.color : undefined,
  id,
  calendar_id: draft.calendar_id,
  title: draft.title,
  start: draft.start,
  end: draft.end,
  day: draft.day,
  last_day: draft.last_day,
  place: draft.place,
  notes: draft.notes,
  link: draft.link,
  repeats: series && draft.repeat ? draft.repeat !== 'never' : (from?.repeats ?? !!draft.repeat),
  // A new event gets its own id from the core, and one time of a series or one that goes to another
  // calendar can get another one.
  ...(from && !from.repeats && !series && from.calendar_id === draft.calendar_id
    ? { can_edit: true }
    : { can_edit: false, saving: true }),
})

/** What is the same as before stays the same object, so that nothing is worked out or drawn again. */
const same = <T>(old: T | null | undefined, now: T): T =>
  old && JSON.stringify(old) === JSON.stringify(now) ? old : now

function sameEvents(old: CalendarItem[] | undefined, now: CalendarItem[]): CalendarItem[] {
  if (!old) return now
  const known = new Map(old.map((e) => [e.id, e]))
  const list = now.map((e) => same(known.get(e.id), e))
  return list.length === old.length && list.every((e, i) => e === old[i]) ? old : list
}

/** Months that follow each other, to ask for together. */
function runsOf(keys: string[]): string[][] {
  const out: string[][] = []
  for (const key of [...new Set(keys)].sort()) {
    const run = out.at(-1)
    if (run && run.length < AT_ONCE && monthSpan(run.at(-1)!)[1] === monthSpan(key)[0])
      run.push(key)
    else out.push([key])
  }
  return out
}

/** Of these events what is in one month, as the core would give it. */
function inMonth(list: CalendarItem[], key: string): CalendarItem[] {
  const [from, to] = monthSpan(key)
  return list.filter((e) => e.start < to && Math.max(e.end, e.start + 1) > from)
}

export const useCalendar = create<CalendarState>((set, get) => {
  const read = async (keys: string[]): Promise<void> => {
    await Promise.all(
      runsOf(keys).map(async (run) => {
        const n = ++asks
        for (const key of run) asked.set(key, n)
        const mine = (): string[] => run.filter((key) => asked.get(key) === n)
        try {
          const [from] = monthSpan(run[0]!)
          const [, to] = monthSpan(run.at(-1)!)
          const list = await getClient().calendar.events(from, to)
          const { months } = get()
          const next = mine().map(
            (key) => [key, sameEvents(months[key], inMonth(list, key))] as const,
          )
          for (const [key] of next) stale.delete(key)
          if (next.some(([key, events]) => events !== months[key]))
            set({ months: { ...months, ...Object.fromEntries(next) } })
        } finally {
          for (const key of mine()) asked.delete(key)
        }
      }),
    )
  }

  const lacks = (key: string): boolean =>
    (!(key in get().months) || stale.has(key)) && !asked.has(key)

  /** Reads again what is there. What is on the screen stays until the new answer comes. */
  const again = async (): Promise<void> => {
    // The months around the page, today with what comes next, and what is on its way already: that
    // answer can be from before the change.
    const now = Date.now()
    const page = last ?? [now, now + 1]
    const near = new Set([
      ...monthsOf(now, addDays(now, 7)),
      ...monthsOf(...page, 1),
      ...glances,
      ...asked.keys(),
    ])
    const { months, overview: before } = get()
    for (const key of Object.keys(months)) if (!near.has(key)) stale.add(key)
    const keys = [...near].filter((key) => key in months || asked.has(key))
    // The first time the page does not wait for the list of calendars before it asks for the events.
    const reading = read(before ? keys : [...keys, ...monthsOf(...page)])
    reading.catch(() => undefined) // when the list fails as well, that is what is said
    const overview = await getClient().calendar.overview()
    set((s) => ({
      overview: same(s.overview, {
        ...overview,
        accounts: same(s.overview?.accounts, overview.accounts),
        calendars: same(s.overview?.calendars, overview.calendars),
        logos: same(s.overview?.logos, overview.logos),
      }),
      missing: false,
      error: null,
    }))
    if (overview.server && overview.zone !== ownZone() && !toldZone) {
      toldZone = true
      void getClient()
        .calendar.refresh()
        .catch(() => (toldZone = false))
    }
    await reading
  }

  /** Shows a change at once and takes it back when the server says no. */
  const during = (
    id: string,
    item: CalendarItem | null,
    run: () => Promise<void>,
    failed: { text: string; label?: string; retry?: () => void },
    after?: Promise<unknown>,
  ): Promise<boolean> => {
    set((s) => ({ waiting: { ...s.waiting, [id]: item } }))
    const before = queue.get(id)
    const work = async (): Promise<boolean> => {
      let ok = true
      await before
      await after
      try {
        await run()
      } catch (error) {
        ok = false
        useStore.getState().showToast(errorMessage(error, failed.text), {
          tone: 'error',
          ...(failed.retry && {
            action: { label: failed.label ?? 'Try again', run: failed.retry },
          }),
        })
      }
      await again().catch(() => undefined)
      if (queue.get(id) === mine) {
        queue.delete(id)
        set((s) => {
          const { [id]: _done, ...waiting } = s.waiting
          return { waiting }
        })
      }
      return ok
    }
    const mine = work()
    queue.set(id, mine)
    return mine
  }

  return {
    overview: null,
    missing: false,
    error: null,
    months: {},
    waiting: {},
    view: storedView(),
    at: startOfDay(Date.now()),
    jump: 0,
    year: false,

    async load() {
      const now = startOfDay(Date.now())
      last ??= [now, now + 1]
      try {
        await again()
        await get().need(...last)
      } catch (error) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 403))
          set({ overview: null, missing: true, error: null, months: {} })
        else set({ error: errorMessage(error, 'Your calendars could not be loaded') })
      }
    },

    async need(from, to) {
      last = [from, to]
      if (!get().overview) return
      try {
        await read(monthsOf(from, to).filter(lacks))
        await read(monthsOf(from, to, 1).filter(lacks))
        set({ error: null })
      } catch (error) {
        set({ error: errorMessage(error, 'Your calendars could not be loaded') })
      }
    },

    peek(at) {
      const key = monthKey(at)
      glances = [key, ...glances.filter((k) => k !== key)].slice(0, GLANCES)
      if (get().overview && lacks(key)) void read([key]).catch(() => undefined) // only the dots in the small month miss
    },

    changed() {
      clearTimeout(timer)
      timer = setTimeout(() => void get().load(), 40)
    },

    go(at, view) {
      if (view) globalThis.localStorage?.setItem(VIEW_KEY, view)
      set((s) => ({ at: startOfDay(at), view: view ?? s.view, jump: s.jump + 1, year: false }))
    },

    showYear(at) {
      set((s) => ({ at: startOfDay(at), jump: s.jump + 1, year: true }))
    },

    passed(at) {
      set({ at: startOfDay(at) })
    },

    async toggle(ids, visible) {
      const put = (which: readonly string[], v: boolean): void =>
        set((s) => ({
          overview: s.overview && {
            ...s.overview,
            calendars: s.overview.calendars.map((c) =>
              which.includes(c.id) ? { ...c, visible: v } : c,
            ),
          },
        }))
      put(ids, visible)
      const { show } = getClient().calendar
      const done = await Promise.allSettled(ids.map((id) => show(id, visible)))
      const failed = done.flatMap((r, i) =>
        r.status === 'rejected' ? [{ id: ids[i]!, error: r.reason as unknown }] : [],
      )
      if (!failed.length) return
      put(
        failed.map((f) => f.id),
        !visible,
      )
      useStore
        .getState()
        .showToast(errorMessage(failed[0]!.error, 'That did not work. Try again.'), {
          tone: 'error',
        })
    },

    async save(draft, event, series = false, after) {
      if (event?.merged) {
        const copies = event.merged.filter((e) => e.can_edit)
        // A copy of only this one time does not start to repeat because the others do.
        const saved = copies.map((e) =>
          get().save(
            draftForCopy(e, event, draft),
            e,
            series && (e.repeats || !event.repeats),
            after,
          ),
        )
        return (await Promise.all(saved)).every(Boolean)
      }
      const calendar = getClient().calendar
      const key = crypto.randomUUID()
      const id = event?.id ?? `new-${key}`
      return during(
        id,
        itemOf(draft, id, event, series),
        () => (event ? calendar.change(event.id, draft, series) : calendar.create(draft, key)),
        {
          text: 'The event could not be saved',
          label: 'Open again',
          retry: () =>
            useStore.getState().openDialog({
              type: 'calendar-edit',
              event,
              start: draft,
              ...(series && { series }),
            }),
        },
        after,
      )
    },

    remove(event, series) {
      for (const e of copiesOf(event))
        if (e.can_edit)
          void during(e.id, null, () => getClient().calendar.remove(e.id, series && !!e.repeats), {
            text: 'The event could not be deleted',
          })
    },
  }
})

/**
 * Whether calendars can be connected and removed from here. A browser can do that in the Cloud; a computer
 * keeps that to its own app.
 */
export const useCanConnect = (): boolean =>
  useCalendar((s) => !isWebVersion || !!s.overview?.server)

/** The page of Infaris and Microsoft comes back to the computer that asked, which a web page cannot catch. */
export const canSignInHere = (provider: CalendarProvider): boolean =>
  !isWebVersion || (provider !== 'infaris' && provider !== 'microsoft')

/** Whether there is a calendar that an event can go in. */
export const canWrite = (): boolean =>
  !!useCalendar.getState().overview?.calendars.some((c) => !c.read_only)
