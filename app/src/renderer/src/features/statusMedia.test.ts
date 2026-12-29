import { describe, expect, it, vi } from 'vitest'
import type { Attachment } from '@/api/types'
import type { StatusGroup } from '@/lib/status'
import { message } from '@/testing/fixtures'
import {
  fetchable,
  giveViewerPriority,
  isLost,
  loadTileCover,
  mediaAhead,
  mediaOf,
  nextUp,
  stopOnLeave,
  storyFiles,
} from './statusMedia'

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

describe('story images', () => {
  const image = () => {
    const tile = new EventTarget() as HTMLImageElement
    tile.src = ''
    tile.getAttribute = () => tile.src || null
    tile.removeAttribute = vi.fn(() => {
      tile.src = ''
    })
    return tile
  }

  it('stops a download only when the image really left the viewer', async () => {
    const photo = Object.assign(image(), { src: 'photo', isConnected: true, complete: false })
    stopOnLeave(photo)?.()
    await Promise.resolve()
    expect(photo.src).toBe('photo')
    stopOnLeave(photo)?.()
    photo.isConnected = false
    await Promise.resolve()
    expect(photo.src).toBe('')
  })

  it('does not wait a second time for an image already on the tile', () => {
    const tile = Object.assign(image(), { src: 'one', complete: true })
    const more = Array.from({ length: 5 }, image)
    const leave = loadTileCover(tile, 'one')
    const stop = more.map((next) => loadTileCover(next, 'two'))
    try {
      expect(more.every((next) => next.src === 'two')).toBe(true)
      expect(tile.removeAttribute).not.toHaveBeenCalled()
    } finally {
      leave()
      stop.forEach((remove) => remove())
    }
    const changed = loadTileCover(tile, 'new')
    try {
      expect(tile.src).toBe('new')
    } finally {
      changed()
    }
  })

  it('makes room for the open story and resumes the same tiles when it closes', async () => {
    const tiles = Array.from({ length: 7 }, image)
    const stop = tiles.map((tile, i) => loadTileCover(tile, String(i)))
    const active = () => tiles.map((t) => t.src).filter(Boolean)
    expect(active()).toEqual(['0', '1', '2', '3', '4'])
    const close = giveViewerPriority()
    try {
      expect(active()).toEqual(['0', '1', '2'])
      close()
      await Promise.resolve()
      expect(active()).toEqual(['0', '1', '2', '3', '4'])
    } finally {
      stop.forEach((leave) => leave())
    }
  })

  it('skips tiles that went away and frees each place once', async () => {
    const close = giveViewerPriority()
    const tiles = Array.from({ length: 7 }, image)
    const stop = tiles.map((tile, i) => loadTileCover(tile, String(i)))
    try {
      stop[3]!()
      tiles[0]!.dispatchEvent(new Event('load'))
      tiles[1]!.dispatchEvent(new Event('error'))
      await Promise.resolve()
      expect(tiles.map((t) => t.src)).toEqual(['0', '1', '2', '', '4', '5', ''])
      stop[0]!() // a loaded tile leaving does not free another place
      await Promise.resolve()
      expect(tiles[6]!.src).toBe('')
      stop[2]!()
      await Promise.resolve()
      expect(tiles[2]!.removeAttribute).toHaveBeenCalledWith('src')
      expect(tiles[6]!.src).toBe('6')
    } finally {
      stop.forEach((leave) => leave())
      close()
    }
  })

  it('does not start any more requests while closing the page', async () => {
    const tiles = Array.from({ length: 8 }, image)
    const stop = tiles.map((tile) => loadTileCover(tile, 'cover'))
    stop.forEach((leave) => leave())
    await Promise.resolve()
    expect(tiles.slice(5).every((tile) => !tile.src)).toBe(true)
    for (const tile of tiles.slice(5)) expect(tile.removeAttribute).not.toHaveBeenCalled()
  })
})

describe('preparing the next update', () => {
  it('leaves large files, retries and files already in the queue for the viewer', () => {
    const prepare = (patch: Partial<Attachment>) =>
      mediaAhead(message('m', { attachments: [story(patch)] }))
    expect(prepare({ kind: 'image', state: 'on_demand' })?.kind).toBe('image')
    expect(prepare({ size: 25_000_000 })?.kind).toBe('video')
    expect(prepare({ size: 25_000_001 })).toBeUndefined()
    expect(prepare({ state: 'on_demand', size: 25_000_001 })).toBeUndefined()
    expect(prepare({ state: 'on_demand', retry_ref: '' })).toBeUndefined()
    expect(prepare({ state: 'failed' })).toBeUndefined()
    expect(prepare({ state: 'queued' })).toBeUndefined()
    expect(prepare({ state: 'gone' })).toBeUndefined()
    expect(mediaAhead()).toBeUndefined()
  })

  it('uses the same request when opening it before or after it was queued', async () => {
    const request = vi.fn(async (id: string) => message(id))
    const files = storyFiles(request)
    files.prepare('a', 'one')
    files.prepare('a', 'one')
    await files.open('a', 'one', false)
    files.prepare('b', 'two')
    await Promise.resolve()
    await files.open('b', 'two', false)
    expect(request.mock.calls).toEqual([
      ['a', 'one'],
      ['b', 'two'],
    ])
  })

  it('shares an opening in progress, including the retry of a preview that failed', async () => {
    const request = vi.fn(async (id: string) => message(id))
    const files = storyFiles(request)
    await Promise.all([files.open('a', 'one', false), files.open('a', 'one', false)])
    expect(request).toHaveBeenCalledTimes(1)
    request.mockRejectedValueOnce(new Error('offline'))
    files.prepare('b', 'two')
    await Promise.all([files.open('b', 'two', false), files.open('b', 'two', false)])
    expect(request).toHaveBeenCalledTimes(3)
    await files.open('b', 'two', true)
    expect(request).toHaveBeenCalledTimes(4)
  })

  it('gives a failed download another try and respects a changed file', async () => {
    const request = vi.fn(async (id: string) => message(id))
    const files = storyFiles(request)
    files.prepare('a', 'one')
    await files.open('a', 'one', true)
    files.prepare('b', 'two')
    await files.open('b', 'new', false)
    expect(request.mock.calls).toEqual([
      ['a', 'one'],
      ['a', 'one'],
      ['b', 'two'],
      ['b', 'new'],
    ])
  })

  it('retries if the request fails while the viewer takes it over', async () => {
    const request = vi.fn(async (id: string) => message(id)).mockRejectedValueOnce(new Error())
    const files = storyFiles(request)
    files.prepare('a', 'one')
    expect((await files.open('a', 'one', false)).id).toBe('a')
    expect(request).toHaveBeenCalledTimes(2)
  })
})
