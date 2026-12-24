import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Attachment, Message, SharedQuery } from '@/api/types'
import type { MediaItem } from '@/store/types'
import { lineState, onSearchKey, savable, savedText } from '../FilesPanel'
import { Thumb, thumbKey } from '../Viewer'
import { stillComing, wantedAhead } from './ahead'
import { ImageStage } from './ImageStage'
import { applyMessage } from './live'
import { shownPicture } from './preview'
import { allShared, withChange, type Found } from './shared'

const asked: (SharedQuery & { cursor?: string })[] = []
// The store reads the window it lives in, which there is none of here.
vi.mock('@/store', () => ({ useStore: () => null }))
vi.mock('@/api/session', () => ({
  getClient: () => ({
    mediaUrl: (url: string, width?: number) => `core${url}${width ? `?w=${width}` : ''}`,
    shared: (query: SharedQuery) => {
      asked.push(query)
      const next_cursor = query.cursor ? '' : 'more'
      return Promise.resolve({ messages: [message(query.cursor || 'first')], next_cursor })
    },
  }),
}))

const photo = (a: Partial<Attachment> = {}): Attachment => ({
  id: 'p',
  kind: 'image',
  mime: 'image/jpeg',
  name: '',
  url: '/v1/media/p',
  ...a,
})
const waiting = (ref: string, a: Partial<Attachment> = {}): Attachment =>
  photo({ id: '', url: '', state: 'on_demand', retry_ref: ref, ...a })
function message(id: string, ...attachments: Attachment[]): Message {
  return {
    id,
    chat_id: 'c',
    timestamp: 100,
    text: '',
    status: 'sent',
    attachments,
  } as unknown as Message
}
const items = (...list: Attachment[]): MediaItem[] =>
  list.map((attachment, i) => ({ attachment, message: message(`m${i}`, attachment) }))

describe('fetching ahead', () => {
  it('asks for the next two and the previous photo, the next one last', () => {
    const all = items(...['a', 'b', 'c', 'd', 'e', 'f'].map((ref) => waiting(ref)))
    expect(wantedAhead(all, 2, new Set()).map((w) => w.ref)).toEqual(['e', 'b', 'd'])
  })
  it('leaves out what is large, is no photo, failed, is here or was asked for', () => {
    const all = items(
      waiting('large', { size: 26_000_000 }),
      photo(),
      waiting('film', { kind: 'video' }),
      waiting('once'),
    )
    expect(wantedAhead(all, 1, new Set(['once']))).toEqual([])
    expect(wantedAhead(items(photo(), waiting('x', { state: 'failed' })), 0, new Set())).toEqual([])
  })
  it('waits while the photo on the screen is on its way', () => {
    expect(stillComing(waiting('a'))).toBe(true)
    expect(stillComing(waiting('a', { state: 'queued' }))).toBe(true)
    expect(stillComing(waiting('a', { size: 26_000_000 }))).toBe(false)
    expect(stillComing(photo())).toBe(false)
  })
})

describe('a file that arrives', () => {
  const [first, second] = [waiting('a'), waiting('b')]
  const both = message('m', first, second)
  const list = [first, second].map((attachment) => ({ attachment, message: both }))

  it('takes the place of the one that waited, in the same message', () => {
    const arrived = photo({ id: 'new' })
    const next = applyMessage(list, message('m', first, arrived))
    expect(next[1]!.attachment).toBe(arrived)
    expect(next[0]!.attachment).toBe(first)
  })
  it('takes only the arrival from an answer that can be older than a change', () => {
    const here = photo({ id: 'here' })
    const now = applyMessage(list, message('m', first, here))
    // Asked before the second one came in, answered after it.
    const late = applyMessage(now, message('m', photo({ id: 'new' }), second), true)
    expect(late[0]!.attachment.id).toBe('new')
    expect(late[1]!.attachment).toBe(here)
    expect(applyMessage(now, message('m', first, second), true)).toBe(now)
  })
  it('keeps its button in the strip, and so the focus', () => {
    const next = applyMessage(list, message('m', first, photo({ id: 'new' })))
    expect(next.map(thumbKey)).toEqual(list.map(thumbKey))
    expect(new Set(list.map(thumbKey)).size).toBe(2)
  })
  it('leaves the list alone for another message or a deleted one', () => {
    expect(applyMessage(list, message('other', photo()))).toBe(list)
    expect(applyMessage(list, message('m'))).toBe(list)
  })
})

describe('the preview', () => {
  const img = (src: string, naturalWidth: number, complete = true) => ({
    src,
    naturalWidth,
    complete,
  })
  it('is exactly the largest address of the file that is on the page', () => {
    const images = [
      img('http://core/v1/media/p?token=t&w=64', 64),
      img('http://core/v1/media/p?token=t&w=560', 560),
      img('http://core/v1/media/p?token=t', 4000, false),
      img('http://core/v1/media/pp?token=t&w=900', 900),
    ]
    expect(shownPicture(images, '/v1/media/p')).toBe('http://core/v1/media/p?token=t&w=560')
    expect(shownPicture(images, '/v1/media/q')).toBeUndefined()
    expect(shownPicture(images, '')).toBeUndefined()
  })
  it('stands in the box of the photo, without a spinner at once', () => {
    const html = renderToStaticMarkup(
      createElement(ImageStage, {
        src: 'full',
        preview: 'small',
        width: 300,
        height: 200,
        name: 'Photo',
        onBackdrop: () => undefined,
      }),
    )
    expect(html).toContain('lightbox-preview sized')
    expect(html).toContain('width:300px;height:200px')
    expect(html).not.toContain('spinner')
  })
})

it('shows a video in the strip as a picture, not as a player', () => {
  const [item] = items(photo({ kind: 'video', mime: 'video/mp4' }))
  const html = renderToStaticMarkup(
    createElement(Thumb, { item: item!, near: true, current: false, onPick: () => undefined }),
  )
  expect(html).toContain('<img')
  expect(html).not.toContain('<video')
})

describe('the panel of a chat', () => {
  const found: Found = { key: 'k', messages: [message('old', photo())], cursor: 'more' }
  const follow = { chatIds: ['c'], kind: 'media' as const }
  const later = (id: string, more: Partial<Message> = {}): Message => ({
    ...message(id, photo()),
    timestamp: 200,
    ...more,
  })

  it('empties the search on Escape, and leaves the next one to close it', () => {
    const press = (key: string, text: string) => {
      const e = { key, stopPropagation: vi.fn() }
      const clear = vi.fn()
      onSearchKey(e as unknown as Parameters<typeof onSearchKey>[0], text, clear)
      return [e.stopPropagation.mock.calls.length, clear.mock.calls.length]
    }
    expect(press('Escape', 'x')).toEqual([1, 1])
    expect(press('Escape', '')).toEqual([0, 0])
    expect(press('a', 'x')).toEqual([0, 0])
  })
  it('does not say "1 of 1 files"', () => {
    expect(savedText(1, 1)).toBe('Saved')
    expect(savedText(1, 3)).toBe('Saved 1 of 3 files')
  })
  it('takes in a new message of its chats', () => {
    expect(withChange(found, later('new'), follow).messages.map((m) => m.id)).toEqual([
      'new',
      'old',
    ])
  })
  it('does not take in one that a later page brings, or that does not belong', () => {
    for (const other of [
      later('early', { timestamp: 50 }),
      later('elsewhere', { chat_id: 'd' }),
      later('going', { status: 'pending' }),
      later('words', { attachments: [] }),
    ])
      expect(withChange(found, other, follow)).toBe(found)
    expect(withChange(found, later('new'))).toBe(found)
  })
  it('drops what was deleted', () => {
    expect(withChange(found, later('old', { deleted: true }), follow).messages).toEqual([])
  })
  it('reads every page when all of it is wanted', async () => {
    asked.length = 0
    const all = await allShared({ kind: 'files', q: 'x', chatIds: ['c', 'd'] })
    expect(all.map((m) => m.id)).toEqual(['first', 'more'])
    expect(asked[0]).toMatchObject({ kind: 'files', q: 'x', chat_ids: 'c,d', limit: 200 })
  })
  it('counts what "Save all" leaves out', () => {
    const all = [message('a', photo(), waiting('w')), message('b', photo())]
    expect(savable(all, 'media')).toMatchObject({ total: 3, list: { length: 2 } })
    expect(savable(all, 'media', 1)).toMatchObject({ total: 3, list: { length: 1 } })
  })
})

describe('a file in the list', () => {
  it('says why it is not here, and nothing when it is', () => {
    expect(lineState(photo({ kind: 'file' }))).toBe('')
    expect(lineState(waiting('later-1', { kind: 'file' }))).toBe('Not downloaded yet')
    expect(lineState(waiting('', { state: 'gone' }))).toBe('This file is no longer available.')
    expect(lineState(waiting('later-1'), 'Could not download it')).toBe('Could not download it')
  })
})
