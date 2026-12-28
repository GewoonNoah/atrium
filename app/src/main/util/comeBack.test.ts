import { expect, it } from 'vitest'
import { COME_BACK_MS, isBack, readComeBack } from './comeBack'

it('reads what was left behind, and nothing odd', () => {
  const note = { version: '2.0.0', at: 1000, hidden: true, chats: ['a'] }
  expect(readComeBack(JSON.stringify(note))).toEqual(note)
  expect(readComeBack(JSON.stringify({ ...note, hidden: 1, chats: [3, '', 'b'] }))).toEqual({
    ...note,
    hidden: false,
    chats: ['b'],
  })
  expect(readComeBack('{"version":2}')).toBeNull()
  expect(readComeBack('no')).toBeNull()
})

it('only counts for the start right after it', () => {
  const note = { version: '2.0.0', at: 1000, hidden: true, chats: [] }
  expect(isBack(note, 2000)).toBe(true)
  expect(isBack(note, 1000 + COME_BACK_MS)).toBe(false)
  expect(isBack(note, 10)).toBe(false)
  expect(isBack(null, 2000)).toBe(false)
})
