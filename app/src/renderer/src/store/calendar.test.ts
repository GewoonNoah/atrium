import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ownZone, type CalendarDraft, type CalendarItem } from '@/api/calendar'
import type { AtriumClient } from '@/api/http'
import { setClient } from '@/api/session'
import { timesOn } from '@/features/calendar/text'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useCalendar } = await import('./calendar')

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

  it('locks what gets another id from the core', async () => {
    const { save } = useCalendar.getState()
    const all = [
      save(draft(at(28, 11))),
      save(draft(at(28, 11)), event({ id: 'r', repeats: true })),
      save(draft(at(28, 11)), event()),
    ]
    const { r, e1, ...rest } = useCalendar.getState().waiting
    expect(r).toMatchObject({ can_edit: false, saving: true })
    expect(Object.values(rest)[0]).toMatchObject({ can_edit: false, saving: true })
    expect(e1).toMatchObject({ can_edit: true })
    await vi.waitFor(() => expect(open).toHaveLength(3))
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

it('says when an event of the day before ends', () => {
  const night = event({ start: at(28, 23), end: at(29, 1) })
  expect(timesOn(night, at(28, 0))).toHaveLength(2)
  expect(timesOn(night, at(29, 0))[0]).toMatch(/^Until /)
  expect(timesOn(event({ start: at(27, 9), end: at(30, 9) }), at(28, 0))).toEqual(['All day'])
})
