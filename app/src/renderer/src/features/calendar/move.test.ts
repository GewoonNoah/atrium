import { beforeEach, expect, it, vi } from 'vitest'
import type { CalendarDraft, CalendarItem } from '@/api/calendar'

vi.mock('@/lib/sound', () => ({ playSound: () => undefined, SOUNDS: [] }))
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useStore } = await import('@/store')
const { useCalendar } = await import('@/store/calendar')
const { groupOf, usePicked } = await import('@/store/calendarPicked')
const { moveGroup } = await import('./move')

const at = (day: number, hour = 0): number => new Date(2026, 11, day, hour).getTime()
const event = (id: string, more: Partial<CalendarItem> = {}): CalendarItem => ({
  ...{ id, calendar_id: 'c', title: id, start: at(28, 9), end: at(28, 10), can_edit: true },
  ...more,
})
const save = vi.fn(
  async (_draft: CalendarDraft, _event?: CalendarItem, _series?: boolean, _after?: unknown) => true,
)
const openDialog = vi.fn()
const showToast = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  useCalendar.setState({ save })
  useStore.setState({ openDialog, showToast })
  usePicked.setState({ events: [] })
})

it('moves everything that was chosen, and puts it back', async () => {
  const a = event('a')
  const b = event('b', { day: '2026-12-29', last_day: '2026-12-29', start: at(29), end: at(30) })
  usePicked.getState().toggle(a)
  usePicked.getState().toggle(b)
  moveGroup(groupOf(a, false), 2)
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ start: at(30, 9) }),
    a,
    false,
    undefined,
  )
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ day: '2026-12-31', last_day: '2026-12-31' }),
    b,
    false,
    save.mock.results[0]!.value,
  )
  expect(usePicked.getState().events).toEqual([])
  const { undo } = showToast.mock.lastCall![1] as { undo: () => void }
  undo()
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4))
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ start: at(28, 9) }),
    expect.objectContaining({ id: 'a', start: at(30, 9) }),
    false,
    undefined,
  )
})

it('asks once when others are invited or an event repeats', () => {
  moveGroup([event('a', { guests: 2 }), event('b', { repeats: true })], 1)
  expect(save).not.toHaveBeenCalled()
  expect(openDialog).toHaveBeenCalledOnce()
  const { type, run } = openDialog.mock.lastCall![0] as { type: string; run: () => void }
  expect(type).toBe('confirm')
  run()
  expect(save).toHaveBeenCalledTimes(2)
  expect(showToast.mock.lastCall![1]).toEqual({})
})

it('drags one that was not chosen on its own, or with Shift along', () => {
  const [a, b] = [event('a'), event('b')]
  usePicked.getState().toggle(a)
  expect(groupOf(b, false)).toEqual([b])
  expect(groupOf(b, true)).toEqual([a, b])
})

it('lets go of what is gone and of what cannot be changed', () => {
  const { toggle, keep } = usePicked.getState()
  for (const id of ['a', 'b', 'c']) toggle(event(id))
  const fresh = event('a', { title: 'New' })
  keep([fresh, event('b', { can_edit: false })])
  expect(usePicked.getState().events).toEqual([fresh])
})
