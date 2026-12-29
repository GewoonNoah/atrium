import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Attachment } from '@/api/types'
import { FileFacts, lengthOf, MoreFileFacts } from './FileDetails'
import { readIndex, readMedia, readStart, type MediaFile } from './mediaFile'

vi.mock('@/store', () => ({ useStore: () => null }))

const chars = (text: string): number[] => [...text].map((c) => c.charCodeAt(0))
const be16 = (n: number): number[] => [n >> 8, n & 255]
const be32 = (n: number): number[] => [...be16(n >>> 16), ...be16(n & 0xffff)]
const none = (n: number): number[] => Array<number>(n).fill(0)
const box = (type: string, ...data: number[][]): number[] => {
  const all = data.flat()
  return [...be32(all.length + 8), ...chars(type), ...all]
}
const clock = (made: number, scale: number, length: number): number[] =>
  [0, made, 0, scale, length].flatMap(be32)

const track = (kind: string, entry: number[], turned = false): number[] =>
  box(
    'trak',
    box('tkhd', none(40), be32(turned ? 0 : 65536), be32(turned ? 65536 : 0), none(36)),
    box(
      'mdia',
      box('mdhd', clock(0, 600, 6000)),
      box('hdlr', none(8), chars(kind)),
      box(
        'minf',
        box(
          'stbl',
          box('stsd', none(4), be32(1), entry),
          box('stts', none(4), be32(1), be32(300), be32(20)),
        ),
      ),
    ),
  )
const MADE = Date.UTC(2026, 10, 14, 9, 30) / 1000 + 2_082_844_800
const key = (name: string): number[] => box('mdta', chars(`com.apple.quicktime.${name}`))
const value = (n: number, text: string): number[] => {
  const data = box('data', none(8), chars(text))
  return [...be32(data.length + 8), ...be32(n), ...data]
}
const inside = [
  ...box('mvhd', clock(MADE, 1000, 10_000)),
  ...track('vide', box('hvc1', none(24), be16(1920), be16(1080), none(50)), true),
  ...track('soun', box('mp4a', none(16), be16(2), none(6), be32(48_000 * 65536))),
  ...box(
    'meta',
    box('hdlr', none(20)),
    box('keys', none(4), be32(2), key('model'), key('location.ISO6709')),
    box('ilst', value(1, 'iPhone 15 Pro'), value(2, '+52.1550+005.3872+003.1/')),
  ),
]
const video = [...box('ftyp', chars('qt  '), none(8)), ...box('mdat', none(400_000))]

describe('what a video or sound says about itself', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('finds the index at the end, without reading what is before it', async () => {
    const whole = new Uint8Array([...video, ...box('moov', inside)])
    let asked = 0
    vi.stubGlobal('fetch', (_: string, init: { headers: { Range: string } }) => {
      const [from, to] = /(\d+)-(\d+)/.exec(init.headers.Range)!.slice(1).map(Number)
      const part = whole.slice(from, to! + 1)
      asked += part.length
      const headers = { 'content-range': `bytes ${from}-${to}/${whole.length}` }
      return Promise.resolve(new Response(part, { status: 206, headers }))
    })
    const { size, file } = await readMedia('video', new AbortController().signal)
    expect(size).toBe(whole.length)
    expect(asked).toBeLessThan(300_000)
    expect(file).toEqual({
      format: 'MOV',
      length: 10,
      takenAt: Date.UTC(2026, 10, 14, 9, 30),
      video: { codec: 'H.265 (HEVC)', width: 1080, height: 1920, fps: 30 },
      sound: { codec: 'AAC', channels: 2, rate: 48_000 },
      device: 'iPhone 15 Pro',
      software: undefined,
      place: { lat: 52.155, lng: 5.3872 },
    })
  })

  it('survives an index that is damaged anywhere', () => {
    const whole = new Uint8Array(inside)
    for (let i = 0; i < whole.length; i++) {
      expect(() => readIndex(whole.slice(0, i), {})).not.toThrow()
      for (const wrong of [0, 1, 255]) {
        const bad = whole.slice()
        bad[i] = wrong
        expect(() => readIndex(bad, {})).not.toThrow()
      }
    }
  })

  it('reads sounds and the version of a PDF', () => {
    const start = (...data: number[][]): MediaFile => readStart(new Uint8Array(data.flat()))
    expect(start(chars('OggS'), none(22), [1, 19], chars('OpusHead'), [1, 1], none(9))).toEqual({
      format: 'Ogg',
      sound: { codec: 'Opus', channels: 1, rate: 48_000 },
    })
    expect(start([0xff, 0xfb, 0x90, 0x64], none(20))).toEqual({
      format: 'MP3',
      sound: { codec: 'MP3', channels: 2, rate: 44_100 },
    })
    expect(start(chars('%PDF-1.7\n'), none(20))).toEqual({ format: 'PDF 1.7' })
    expect(start(chars('Just a text.'))).toEqual({})
    expect(start([])).toEqual({})
  })
})

describe('the details beside a file', () => {
  const film: Attachment = {
    id: 'v',
    kind: 'video',
    mime: 'video/mp4',
    name: '',
    url: '/v1/media/v',
    width: 1280,
    height: 720,
    duration_ms: 65_000,
  }
  const text = (kind: typeof FileFacts, a: Attachment, file: MediaFile | null): string =>
    renderToStaticMarkup(createElement(kind, { attachment: a, size: 13_000_000, file })).replace(
      /<[^>]+>/g,
      ' ',
    )

  it('shows what the message says before the file is read', () => {
    const shown = text(FileFacts, film, null)
    for (const part of ['Video', '12.4 MB', '1:05', '1280 × 720']) expect(shown).toContain(part)
    expect(shown).not.toContain('Recording')
    expect(text(MoreFileFacts, film, null)).toContain('1.6 Mbps')
  })
  it('shows a document with its pages', () => {
    const file: Attachment = { ...film, kind: 'file', mime: '', name: 'plan.docx', pages: 3 }
    const shown = text(FileFacts, { ...file, duration_ms: undefined }, {})
    for (const part of ['File', 'plan.docx', 'DOCX', 'Pages']) expect(shown).toContain(part)
    expect(shown).not.toContain('Duration')
  })
  it('writes a length', () => {
    expect([0.2, 7, 750, 3723].map(lengthOf)).toEqual(['0:01', '0:07', '12:30', '1:02:03'])
  })
})
