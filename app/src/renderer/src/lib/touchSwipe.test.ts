import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTouchSwipe, touchGesture, type TouchSwipe } from './touchSwipe'

const at = (clientX: number, clientY = 100, more: object = {}) => ({
  pointerId: 1,
  pointerType: 'touch',
  isPrimary: true,
  clientX,
  clientY,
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
