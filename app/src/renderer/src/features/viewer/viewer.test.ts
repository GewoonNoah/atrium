import { describe, expect, it } from 'vitest'
import type { Attachment, Message } from '@/api/types'
import { browse, stageOf } from './kind'
import { FIT, MAX_ZOOM, hold, turnedScale, zoomAt } from './view'

const file = (a: Partial<Attachment>): Attachment => ({
  id: 'a',
  kind: 'file',
  mime: 'application/octet-stream',
  name: '',
  url: '',
  ...a,
})
const message = (id: string, ...attachments: Attachment[]): Message =>
  ({ id, chat_id: 'c', attachments }) as unknown as Message

describe('stageOf', () => {
  it('knows how to show each kind', () => {
    expect(stageOf(file({ kind: 'image', mime: 'image/jpeg' }))).toBe('image')
    expect(stageOf(file({ mime: 'image/png', name: 'scan.png' }))).toBe('image')
    expect(stageOf(file({ mime: 'video/mp4', name: 'film.mp4' }))).toBe('video')
    expect(stageOf(file({ mime: 'audio/mpeg', name: 'song.mp3' }))).toBe('audio')
    expect(stageOf(file({ mime: 'application/pdf', name: 'offer' }))).toBe('document')
    expect(stageOf(file({ name: 'plan.docx' }))).toBe('document')
    expect(stageOf(file({ name: 'all.zip' }))).toBe('other')
  })
  it('does not run what a stranger sent', () => {
    expect(stageOf(file({ mime: 'image/svg+xml', name: 'logo.svg' }))).toBe('other')
    expect(stageOf(file({ mime: 'text/html', name: 'page.html' }))).toBe('other')
  })
  it('waits for a file that is not here', () => {
    expect(stageOf(file({ kind: 'image', state: 'on_demand' }))).toBe('waiting')
  })
})

describe('browse', () => {
  const photo = file({ id: 'p', kind: 'image' })
  const old = file({ id: '', kind: 'image', state: 'on_demand', retry_ref: 'later-1' })
  const older = file({ id: '', kind: 'image', state: 'on_demand', retry_ref: 'later-2' })
  const refused = file({ id: '', kind: 'video', state: 'too_large' })
  const pdf = file({ id: 'd', name: 'a.pdf' })
  const all = [message('1', older), message('2', old, pdf), message('3', photo, refused)]

  it('walks through photos and videos, also those that are not here yet', () => {
    const { items, index } = browse(all, all[1]!, old)
    expect(items.map((i) => i.attachment)).toEqual([older, old, photo])
    expect(index).toBe(1)
  })
  it('keeps files apart', () => {
    expect(browse(all, all[1]!, pdf)).toEqual({
      items: [{ attachment: pdf, message: all[1] }],
      index: 0,
    })
  })
  it('finds the same photo in the message that was clicked', () => {
    const twice = [message('1', photo), message('2', photo)]
    expect(browse(twice, twice[1]!, photo).index).toBe(1)
  })
})

describe('zoom', () => {
  const stage = { width: 1000, height: 600 }
  it('keeps the point under the cursor in place', () => {
    const v = zoomAt(FIT, 2, { x: 100, y: 50 })
    expect(v).toEqual({ scale: 2, x: -100, y: -50 })
    expect(zoomAt(v, 1, { x: 0, y: 0 })).toEqual(FIT)
    expect(zoomAt(FIT, 99, { x: 0, y: 0 }).scale).toBe(MAX_ZOOM)
  })
  it('does not let the picture leave the window', () => {
    const picture = { width: 800, height: 600 }
    expect(hold({ scale: 2, x: 5000, y: -5000 }, picture, stage)).toEqual({
      scale: 2,
      x: 300,
      y: -300,
    })
    // Narrower than the window: it stays in the middle.
    expect(hold({ scale: 2, x: 80, y: 0 }, { width: 300, height: 600 }, stage).x).toBe(0)
  })
  it('makes a picture on its side fit', () => {
    const natural = { width: 4000, height: 2000 }
    expect(turnedScale({ width: 1000, height: 500 }, natural, stage)).toBe(0.6)
    expect(turnedScale({ width: 200, height: 100 }, { width: 200, height: 100 }, stage)).toBe(1)
  })
})
