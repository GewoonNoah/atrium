import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ownZone, type Calendar, type CalendarDraft, type CalendarItem } from '@/api/calendar'
import type { AtriumClient } from '@/api/http'
import { setClient } from '@/api/session'
import { timesOn } from '@/features/calendar/text'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useCalendar } = await import('./calendar')
const { withColor } = await import('@/lib/eventColor')

const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime()
const event = (more: Partial<CalendarItem> = {}): CalendarItem => ({
  ...{ id: 'e1', calendar_id: 'c', title: 'Plan', start: at(28, 9), end: at(28, 10) },
  can_edit: true,
  ...more,
})
const draft = (start: number): CalendarDraft => ({
  ...{ calendar_id: 'c', title: 'Plan', start, end: start + 3_600_000, zone: 'UTC' },
})

/** Every change waits here until the test lets it through. */
let open: (() => void)[] = []
const wait = (): Promise<void> => new Promise((done) => open.push(done))
const change = vi.fn((_id: string, _draft: CalendarDraft) => wait())
const make = vi.fn((_draft: CalendarDraft, _key: string) => wait())
const events = vi.fn(async (_from: number, _to: number): Promise<CalendarItem[]> => [])

beforeEach(() => {
  vi.clearAllMocks()
  open = []
  const overview = { accounts: [], calendars: [], from: 0, to: 0 }
  setClient({
    calendar: { change, create: make, events, overview: async () => overview },
  } as unknown as AtriumClient)
  useCalendar.setState({ overview, months: {}, waiting: {} })
})

describe('changes that are on their way', () => {
  it('waits for the change before it, and keeps showing the last one', async () => {
    const { save } = useCalendar.getState()
    const first = save(draft(at(28, 11)), event())
    const second = save(draft(at(28, 13)), event())
    await vi.waitFor(() => expect(open).toHaveLength(1))
    open[0]!()
    expect(await first).toBe(true)
    expect(useCalendar.getState().waiting.e1?.start).toBe(at(28, 13))
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2))
    open[1]!()
    expect(await second).toBe(true)
    expect(useCalendar.getState().waiting).toEqual({})
  })

  it('shows a change at once that waits for another event', async () => {
    const { save } = useCalendar.getState()
    const first = save(draft(at(28, 11)), event())
    const second = save(draft(at(28, 13)), event({ id: 'e2' }), false, first)
    expect(useCalendar.getState().waiting.e2?.start).toBe(at(28, 13))
    await vi.waitFor(() => expect(change).toHaveBeenCalledOnce())
    open[0]!()
    await first
    await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(2))
    open[1]!()
    expect(await second).toBe(true)
  })

  it('locks what gets another id from the core', async () => {
    const { save } = useCalendar.getState()
    const all = [
      save(draft(at(28, 11))),
      save(draft(at(28, 11)), event({ id: 'r', repeats: true })),
      save(draft(at(28, 11)), event()),
      save({ ...draft(at(28, 11)), calendar_id: 'd' }, event({ id: 'm', color: '#123456' })),
    ]
    const { r, e1, m, ...rest } = useCalendar.getState().waiting
    expect(r).toMatchObject({ can_edit: false, saving: true })
    expect(Object.values(rest)[0]).toMatchObject({ can_edit: false, saving: true })
    expect(e1).toMatchObject({ can_edit: true })
    expect(m).toMatchObject({ calendar_id: 'd', color: undefined, can_edit: false, saving: true })
    await vi.waitFor(() => expect(open).toHaveLength(4))
    open.forEach((done) => done())
    await Promise.all(all)
  })
})

it('changes and deletes a merged event in every calendar that allows it', async () => {
  const remove = vi.fn(async (_id: string, _series: boolean) => undefined)
  setClient({
    calendar: {
      change: async (...a: unknown[]) => void change(...(a as [string, CalendarDraft])),
      remove,
      events,
      overview: async () => useCalendar.getState().overview,
    },
  } as unknown as AtriumClient)
  const copies = [
    event({ notes: 'mine' }),
    event({ id: 'e2', calendar_id: 'd', repeats: true }),
    event({ id: 'e3', calendar_id: 'x', can_edit: false }),
  ]
  const merged = event({ notes: 'mine', repeats: true, merged: copies })
  expect(await useCalendar.getState().save({ ...draft(at(28, 11)), notes: 'mine' }, merged)).toBe(
    true,
  )
  expect(change.mock.calls.map(([id, d]) => [id, d.calendar_id, d.notes, d.start])).toEqual([
    ['e1', 'c', 'mine', at(28, 11)],
    ['e2', 'd', '', at(28, 11)],
  ])
  useCalendar.getState().remove(merged, true)
  await vi.waitFor(() =>
    expect(remove.mock.calls).toEqual([
      ['e1', false],
      ['e2', true],
    ]),
  )
})

it('changes a whole series, but not a loose copy of one time', async () => {
  const calls: unknown[][] = []
  setClient({
    calendar: {
      change: async (...a: unknown[]) => void calls.push([a[0], a[2]]),
      events,
      overview: async () => useCalendar.getState().overview,
    },
  } as unknown as AtriumClient)
  const { save } = useCalendar.getState()
  const loose = event({ id: 'e2', calendar_id: 'd' })
  const merged = event({ repeats: true, merged: [event({ repeats: true }), loose] })
  await save(draft(at(28, 11)), merged, true)
  await save({ ...draft(at(28, 11)), rule: { every: 'week', interval: 1 } }, loose, true)
  expect(calls).toEqual([
    ['e1', true],
    ['e2', false],
    ['e2', true],
  ])
})

it('tells going to a day from scrolling past it', () => {
  const { go, passed } = useCalendar.getState()
  const { jump } = useCalendar.getState()
  passed(at(1, 5))
  expect(useCalendar.getState()).toMatchObject({ at: at(1, 0), jump })
  go(at(1, 5))
  expect(useCalendar.getState().jump).toBe(jump + 1)
})

it('tells a server once in which time zone the person is', async () => {
  const refresh = vi.fn(async () => undefined)
  let zone = 'Pacific/Apia'
  const overview = async () => ({ accounts: [], calendars: [], from: 0, to: 0, server: true, zone })
  setClient({ calendar: { events, refresh, overview } } as unknown as AtriumClient)
  const { load } = useCalendar.getState()
  zone = ownZone()
  await load()
  expect(refresh).not.toHaveBeenCalled()
  // Another device says something else, and may be right.
  zone = 'Pacific/Apia'
  await load()
  await load()
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('reads the month of the small calendar once', async () => {
  const { peek } = useCalendar.getState()
  peek(at(1, 0))
  peek(at(20, 0))
  await vi.waitFor(() => expect(useCalendar.getState().months).toHaveProperty('2026-12'))
  peek(at(2, 0))
  expect(events).toHaveBeenCalledTimes(1)
})

describe('reading the calendars', () => {
  const nov = (day: number): number => new Date(2026, 10, day).getTime()
  const jan = (day: number): number => new Date(2027, 0, day).getTime()

  it('asks for months that follow each other at once, and puts each event in its months', async () => {
    const night = event({ id: 'n', start: nov(30), end: at(2, 0) })
    events.mockResolvedValue([night, event()])
    await useCalendar.getState().need(nov(1), jan(1))
    expect(events.mock.calls[0]).toEqual([nov(1), jan(1)])
    // October and January, around it.
    expect(events).toHaveBeenCalledTimes(3)
    const { months } = useCalendar.getState()
    expect(months['2026-11']!.map((e) => e.id)).toEqual(['n'])
    expect(months['2026-12']!.map((e) => e.id)).toEqual(['n', 'e1'])
    expect(months['2027-01']).toEqual([])
  })

  it('keeps what is the same, so that nothing is drawn again', async () => {
    events.mockImplementation(async () => [event(), event({ id: 'e2' })])
    const { need, load } = useCalendar.getState()
    await need(at(1, 0), at(8, 0))
    const before = useCalendar.getState()
    await load()
    expect(useCalendar.getState().months).toBe(before.months)
    expect(useCalendar.getState().overview).toBe(before.overview)
    events.mockImplementation(async () => [event(), event({ id: 'e2', title: 'Other' })])
    await load()
    const [same, other] = useCalendar.getState().months['2026-12']!
    expect(same).toBe(before.months['2026-12']![0])
    expect(other!.title).toBe('Other')
  })

  it('keeps showing a month that is far away, and reads it again when somebody goes there', async () => {
    const { need, load } = useCalendar.getState()
    const far = new Date(2031, 4, 1).getTime()
    const old = event({ start: far, end: far + 1 })
    events.mockResolvedValue([old])
    await need(far, far + 1)
    await need(at(1, 0), at(2, 0))
    await load()
    expect(useCalendar.getState().months['2031-05']).toEqual([old])
    events.mockClear()
    events.mockResolvedValue([])
    await need(far, far + 1)
    expect(events).toHaveBeenCalled()
    expect(useCalendar.getState().months['2031-05']).toEqual([])
  })

  it('does not wait for the list of calendars before it asks for the events', async () => {
    let done = (): void => undefined
    const list = new Promise<void>((r) => (done = r))
    const overview = { accounts: [], calendars: [], from: 0, to: 0 }
    setClient({
      calendar: { events, overview: () => list.then(() => overview) },
    } as unknown as AtriumClient)
    useCalendar.setState({ overview: null })
    const loading = useCalendar.getState().load()
    expect(events).toHaveBeenCalled()
    done()
    await loading
    expect(useCalendar.getState().overview).toEqual(overview)
  })
})

it('says when an event of the day before ends', () => {
  const night = event({ start: at(28, 23), end: at(29, 1) })
  expect(timesOn(night, at(28, 0))).toHaveLength(2)
  expect(timesOn(night, at(29, 0))[0]).toMatch(/^Until /)
  expect(timesOn(event({ start: at(27, 9), end: at(30, 9) }), at(28, 0))).toEqual(['All day'])
})

describe('the year of a phone', () => {
  it('opens on a day, and closes when somebody goes somewhere', () => {
    const { go, showYear } = useCalendar.getState()
    showYear(at(28, 11))
    expect(useCalendar.getState()).toMatchObject({ year: true, at: at(28, 0) })
    go(at(1, 0), 'month')
    expect(useCalendar.getState()).toMatchObject({ year: false, view: 'month', at: at(1, 0) })
  })
})

describe('a whole group of calendars', () => {
  it('shows and hides them together, and takes back only what failed', async () => {
    const calendar = (id: string): Calendar => ({ id, visible: true }) as Calendar
    const overview = { accounts: [], calendars: ['a', 'b', 'c'].map(calendar), from: 0, to: 0 }
    const show = vi.fn(async (id: string) => {
      if (id === 'b') throw new Error('no')
    })
    setClient({ calendar: { show } } as unknown as AtriumClient)
    useCalendar.setState({ overview })
    const shown = (): boolean[] => useCalendar.getState().overview!.calendars.map((c) => c.visible)
    const done = useCalendar.getState().toggle(['a', 'b'], false)
    expect(shown()).toEqual([false, false, true])
    await done
    expect(shown()).toEqual([false, true, true])
  })

  it('gets one color, or goes back to the original, without touching the others', () => {
    const own = { a: '#111111', z: '#222222' }
    expect(withColor(own, ['a', 'b'], '#333333')).toEqual({
      ...{ a: '#333333', b: '#333333', z: '#222222' },
    })
    expect(withColor(own, ['a', 'b'], null)).toEqual({ z: '#222222' })
  })
})
