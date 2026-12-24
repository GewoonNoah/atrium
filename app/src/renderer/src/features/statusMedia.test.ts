import { describe, expect, it } from 'vitest'
import type { Attachment } from '@/api/types'
import type { StatusGroup } from '@/lib/status'
import { message } from '@/testing/fixtures'
import { fetchable, isLost, mediaOf, nextUp } from './statusMedia'

const story = (patch: Partial<Attachment>): Attachment => ({
  id: '',
  kind: 'video',
  mime: 'video/mp4',
  name: 'story.mp4',
  url: '',
  retry_ref: 'mstory1.2',
  ...patch,
})

describe('the file of an update', () => {
  it('counts before it is here', () => {
    const waiting = story({ state: 'on_demand' })
    expect(mediaOf(message('m', { attachments: [waiting] }))).toBe(waiting)
    expect(mediaOf(message('m', { attachments: [story({ kind: 'file' })] }))).toBeUndefined()
  })

  it('is asked for unless it is here or gone', () => {
    const can = (patch: Partial<Attachment>): boolean => fetchable(story(patch))
    expect([
      can({ state: 'on_demand' }),
      can({ state: 'queued' }),
      can({ state: 'failed' }),
    ]).toEqual([true, true, true])
    expect([can({}), can({ state: 'gone' }), can({ state: 'queued', retry_ref: '' })]).toEqual([
      false,
      false,
      false,
    ])
  })

  it('is only given up on after another try', () => {
    expect(isLost(story({ state: 'failed' }), false)).toBe(false)
    expect(isLost(story({ state: 'failed' }), true)).toBe(true)
    expect(isLost(story({ state: 'gone' }), false)).toBe(true)
    expect(isLost(story({ state: 'queued' }), true)).toBe(false)
    expect(isLost(story({}), true)).toBe(false)
  })
})

describe('nextUp', () => {
  const group = (ids: string[], firstNew: number): StatusGroup =>
    ({ items: ids.map((id) => message(id)), firstNew }) as StatusGroup

  it('goes on with the same person, then with the first new one of the next', () => {
    const a = group(['a1', 'a2'], 0)
    expect(nextUp(a, 0, group(['b1', 'b2'], 1))?.id).toBe('a2')
    expect(nextUp(a, 1, group(['b1', 'b2'], 1))?.id).toBe('b2')
    expect(nextUp(a, 1, group(['b1', 'b2'], -1))?.id).toBe('b1')
    expect(nextUp(a, 1)).toBeUndefined()
  })
})
