import { describe, expect, it } from 'vitest'
import type { Mailbox } from '@/api/mail'
import { boxBlocks, groupBoxes, groupNames, stepBox, stepGroup, type BoxMove } from './mailGroups'

/** "a:Work b" is mailbox a in the group Work and b in none. */
const list = (text: string): Mailbox[] =>
  text.split(' ').map((part) => {
    const [id = '', group] = part.split(':')
    return { id, group } as Mailbox
  })
const ids = (boxes: readonly Mailbox[]): string => boxes.map((b) => b.id).join('')
/** What the core and the store do with a move. */
const after = (boxes: Mailbox[], move: BoxMove | null): string => {
  if (!move) return 'stays'
  const rest = boxes.filter((b) => b.id !== move.id)
  rest.splice(move.position, 0, ...boxes.filter((b) => b.id === move.id))
  return ids(groupBoxes(rest))
}

describe('groups of mailboxes', () => {
  it('stand where their first mailbox is', () => {
    const boxes = list('a b:Work c d:Work e:Home')
    expect(boxBlocks(boxes).map((b) => b.group + ids(b.boxes))).toEqual([
      'a',
      'Workbd',
      'c',
      'Homee',
    ])
    expect(ids(groupBoxes(boxes))).toBe('abdce')
    expect(groupNames(boxes)).toEqual(['Work', 'Home'])
  })
  it('move as a whole', () => {
    const boxes = list('a b:Work c:Work d:Home e:Home')
    expect(after(boxes, stepGroup(boxes, 'Work', 1))).toBe('adebc')
    expect(after(boxes, stepGroup(boxes, 'Work', -1))).toBe('bcade')
    expect(after(boxes, stepGroup(boxes, 'Home', 1))).toBe('stays')
    expect(stepGroup(boxes, 'Gone', 1)).toBeNull()
  })
  it('keep their mailboxes in when one moves', () => {
    const boxes = list('a b:Work c:Work d')
    expect(after(boxes, stepBox(boxes, 'b', 1))).toBe('acbd')
    expect(after(boxes, stepBox(boxes, 'b', -1))).toBe('stays')
    expect(after(boxes, stepBox(boxes, 'c', 1))).toBe('stays')
  })
  it('are passed as one by a mailbox that is not in them', () => {
    const boxes = list('a b:Work c:Work d')
    expect(after(boxes, stepBox(boxes, 'a', 1))).toBe('bcad')
    expect(after(boxes, stepBox(boxes, 'd', -1))).toBe('adbc')
    expect(after(boxes, stepBox(boxes, 'a', -1))).toBe('stays')
  })
})
