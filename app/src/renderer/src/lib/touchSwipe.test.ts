import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRowSwipe,
  createTouchSwipe,
  touchGesture,
  type RowSwipe,
  type TouchSwipe,
} from './touchSwipe'

const at = (clientX: number, clientY = 100, more: object = {}) => ({
  pointerId: 1,
  pointerType: 'touch',
  isPrimary: true,
  clientX,
  clientY,
  timeStamp: 0,
  ...more,
})

let moves: number[]
let done: string[]
let swipe: TouchSwipe

beforeEach(() => {
  vi.stubGlobal('window', { innerWidth: 390 })
  vi.stubGlobal('navigator', {})
  moves = []
  done = []
  swipe = createTouchSwipe(
    (direction) => direction === 'left',
    (offset) => moves.push(offset),
    (direction) => done.push(direction),
  )
})

describe('createTouchSwipe', () => {
  it('does its work when the finger lets go far enough', () => {
    swipe.down(at(300))
    swipe.move(at(260))
    swipe.move(at(200))
    expect(done).toEqual([])
    swipe.up(at(200))
    expect(done).toEqual(['left'])
    expect(moves[0]).toBe(-30)
    expect(moves.at(-1)).toBe(0)
  })

  it('goes back without doing anything when it was not far enough, or came back', () => {
    swipe.down(at(300))
    swipe.move(at(180))
    swipe.move(at(270))
    swipe.up(at(270))
    expect(done).toEqual([])
    expect(moves.at(-1)).toBe(0)
  })

  it('leaves scrolling, a direction without an action, the edge and a mouse alone', () => {
    swipe.down(at(300))
    swipe.move(at(295, 130))
    swipe.move(at(180, 130))
    swipe.up(at(180, 130))
    swipe.down(at(100))
    swipe.move(at(250))
    swipe.up(at(250))
    swipe.down(at(380))
    swipe.move(at(200))
    swipe.up(at(200))
    swipe.down(at(300, 100, { pointerType: 'mouse' }))
    swipe.move(at(100))
    swipe.up(at(100))
    expect(moves).toEqual([])
    expect(done).toEqual([])
  })

  it('stops when the browser takes over', () => {
    swipe.down(at(300))
    swipe.move(at(200))
    swipe.cancel()
    swipe.up(at(200))
    expect(done).toEqual([])
    expect(moves.at(-1)).toBe(0)
  })
})

describe('createRowSwipe', () => {
  let offset: number
  let full: boolean
  let row: RowSwipe
  /** A finger that goes over these places, 100 ms apart unless said otherwise. */
  const drag = (places: number[], step = 100): void => {
    places.forEach((x, i) => row[i ? 'move' : 'down'](at(x, 100, { timeStamp: i * step })))
    row.up(at(places.at(-1) ?? 0, 100, { timeStamp: places.length * step }))
  }

  beforeEach(() => {
    offset = 0
    full = false
    row = createRowSwipe({
      room: (direction) => (direction === 'left' ? 152 : 0),
      width: () => 390,
      move: (to, all) => {
        offset = to
        full = all
      },
      done: (direction) => done.push(direction),
    })
  })

  it('opens the buttons with a short swipe or a flick, and closes them the same way', () => {
    drag([300, 260, 200])
    expect([offset, row.isOpen(), done]).toEqual([-152, true, []])
    drag([200, 280, 330])
    expect([offset, row.isOpen()]).toEqual([0, false])
    drag([300, 280, 260], 10)
    expect(row.isOpen()).toBe(true)
    drag([200, 220, 240], 10)
    expect(row.isOpen()).toBe(false)
  })

  it('stays shut when the finger hardly moved or went where nothing is', () => {
    drag([300, 280, 260])
    expect(row.isOpen()).toBe(false)
    drag([100, 200, 380])
    expect([offset, row.isOpen(), done]).toEqual([0, false, []])
  })

  it('does the first action after a long swipe, also when the buttons were open', () => {
    row.down(at(350))
    row.move(at(300))
    expect(full).toBe(false)
    row.move(at(60))
    expect([full, done]).toEqual([true, []])
    row.up(at(60))
    expect([done, row.isOpen()]).toEqual([['left'], false])
    drag([300, 200])
    drag([300, 200])
    expect(done).toEqual(['left', 'left'])
  })

  it('takes a row that still moves from where it is', () => {
    let place = 0
    const taken = createRowSwipe({
      room: () => 152,
      width: () => 390,
      move: (to) => (offset = to),
      done: () => undefined,
      place: () => place,
    })
    place = -100
    taken.down(at(300))
    taken.move(at(280))
    expect(offset).toBe(-110)
  })

  it('does not tick back and forth for a finger that stays on the line', () => {
    row.down(at(350))
    row.move(at(120))
    expect(full).toBe(true)
    row.move(at(130))
    expect(full).toBe(true)
    row.move(at(160))
    expect(full).toBe(false)
  })

  it('goes back to how it was when the list scrolls instead', () => {
    row.down(at(300))
    row.move(at(100))
    row.cancel()
    expect([offset, row.isOpen(), done]).toEqual([0, false, []])
  })
})

describe('touchGesture', () => {
  it('archives and marks as read until something is chosen', () => {
    const none = { rowSwipeLeft: 'none', rowSwipeRight: 'none' } as const
    expect(touchGesture('left', none)).toBe('archive')
    expect(touchGesture('right', none)).toBe('read')
    const chosen = { rowSwipeLeft: 'pin', rowSwipeRight: 'none' } as const
    expect(touchGesture('left', chosen)).toBe('pin')
    expect(touchGesture('right', chosen)).toBe('none')
  })
})
