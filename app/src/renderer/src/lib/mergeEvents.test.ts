import { describe, expect, it } from 'vitest'
import type { CalendarItem } from '@/api/calendar'
import {
  alwaysMerge,
  chooseFor,
  draftForCopy,
  mergeEvents,
  toAsk,
  twinsOf,
  type MergeChoices,
} from './mergeEvents'

const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime()
const event = (
  id: string,
  calendar_id: string,
  more: Partial<CalendarItem> = {},
): CalendarItem => ({
  ...{ id, calendar_id, title: 'Plan', start: at(28, 9), end: at(28, 10), can_edit: true },
  ...more,
})
const a = event('a', 'work')
const b = event('b', 'home', { title: ' plan ', place: 'Studio', notes: 'mine' })
const next = [
  event('a2', 'work', { start: at(29, 9), end: at(29, 10) }),
  event('b2', 'home', { start: at(29, 9), end: at(29, 10) }),
]

describe('the same event in two calendars', () => {
  it('asks once for a title, and only about the same start and end', () => {
    expect(toAsk([a, b, ...next], {}).map((g) => g.map((e) => e.id))).toEqual([['a', 'b']])
    expect(toAsk([a, event('c', 'home', { end: at(28, 11) })], {})).toEqual([])
    expect(
      toAsk([event('x', 'work', { title: '' }), event('y', 'home', { title: '' })], {}),
    ).toEqual([])
    expect(toAsk([a, { ...b, saving: true }], {})).toEqual([])
  })

  it('shows one after merging, with what both know, also the next time', () => {
    const choices = chooseFor({}, [a, b], 'merge')
    const list = mergeEvents([a, b, ...next], choices)
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ id: 'a', place: 'Studio', merged: [{ id: 'a' }, { id: 'b' }] })
    expect(toAsk(list, choices)).toEqual([])
    expect(mergeEvents([a], choices)[0]?.merged).toBeUndefined()
  })

  it('keeps them apart and does not ask again', () => {
    const choices = chooseFor(chooseFor({}, [a, b], 'merge'), [a, b], 'keep')
    expect(mergeEvents([a, b], choices)).toHaveLength(2)
    expect(toAsk([a, b], choices)).toEqual([])
    expect(twinsOf(a, [a, b]).map((e) => e.id)).toEqual(['b'])
  })

  it('asks again when a third calendar has it too', () => {
    const c = event('c', 'team')
    const choices = chooseFor({}, [a, b], 'merge')
    const list = mergeEvents([a, b, c], choices)
    expect(list).toHaveLength(2)
    expect(toAsk(list, choices)[0]).toHaveLength(3)
  })

  it('can always merge two calendars, except what was kept apart', () => {
    const other = [event('d', 'work', { title: 'Call' }), event('e', 'home', { title: 'Call' })]
    const always = alwaysMerge(chooseFor({}, [a, b], 'keep'), [a, b])
    expect(mergeEvents([a, b, ...other], always)).toHaveLength(2)
    expect(mergeEvents([a, b, ...other], chooseFor(always, other, 'keep'))).toHaveLength(3)
  })

  it('fits in the settings that sync', () => {
    let choices: MergeChoices = alwaysMerge({}, [a, b])
    for (let i = 0; i < 300; i++)
      choices = chooseFor(choices, [event('n', 'team', { title: `Plan ${i}` })], 'keep')
    expect(Object.keys(choices)).toHaveLength(200)
    expect(mergeEvents([a, b], choices)).toHaveLength(1)
    expect(JSON.stringify(choices).length).toBeLessThan(8192)
  })
})

it('changes in a copy only what was changed', () => {
  const shown = mergeEvents([a, b], chooseFor({}, [a, b], 'merge'))[0]!
  const draft = {
    ...{ calendar_id: 'work', title: 'Plan', start: at(28, 11), end: at(28, 12), zone: 'UTC' },
    ...{ place: 'Studio', notes: 'new', link: '' },
  }
  expect(draftForCopy(a, shown, draft)).toMatchObject({
    place: '',
    notes: 'new',
    start: at(28, 11),
  })
  expect(draftForCopy(b, shown, draft)).toMatchObject({ calendar_id: 'home', place: 'Studio' })
})
