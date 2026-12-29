import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Attachment } from '@/api/types'
import { MoreFacts } from './MoreFacts'
import { PhotoFacts } from './PhotoDetails'
import { readHead, readPhoto, shutter } from './photoFile'
import { ratioOf } from './ratio'

vi.mock('@/store', () => ({ useStore: () => null }))

const chars = (text: string): number[] => [...text].map((c) => c.charCodeAt(0))
const be16 = (n: number): number[] => [n >> 8, n & 255]
const be32 = (n: number): number[] => [...be16(n >>> 16), ...be16(n & 0xffff)]
const segment = (marker: number, data: number[]): number[] => [
  0xff,
  marker,
  ...be16(data.length + 2),
  ...data,
]

type Entry = [tag: number, type: number, count: number, data: number[]]
const ascii = (tag: number, text: string): Entry => [tag, 2, text.length + 1, [...chars(text), 0]]
const short = (tag: number, n: number): Entry => [tag, 3, 1, be16(n)]
const ratios = (tag: number, ...pairs: [number, number][]): Entry => [
  tag,
  5,
  pairs.length,
  pairs.flat().flatMap(be32),
]

/** One list of tags at a place in the EXIF data, with the longer values right behind it. */
function tags(at: number, entries: Entry[]): number[] {
  let next = at + 2 + entries.length * 12 + 4
  const behind: number[] = []
  const list = entries.flatMap(([tag, type, count, data]) => {
    const head = [...be16(tag), ...be16(type), ...be32(count)]
    if (data.length <= 4) return [...head, ...data, ...Array<number>(4 - data.length).fill(0)]
    behind.push(...data)
    next += data.length
    return [...head, ...be32(next - data.length)]
  })
  return [...be16(entries.length), ...list, ...be32(0), ...behind]
}

function exif(main: Entry[], shot: Entry[], gps: Entry[]): number[] {
  const build = (a: number, b: number): number[] =>
    tags(8, [...main, [0x8769, 4, 1, be32(a)], [0x8825, 4, 1, be32(b)]])
  const second = 8 + build(0, 0).length
  const shotList = tags(second, shot)
  const third = second + shotList.length
  return [
    ...chars('MM'),
    ...be16(42),
    ...be32(8),
    ...build(second, third),
    ...shotList,
    ...tags(third, gps),
  ]
}

const camera = exif(
  [ascii(0x010f, 'Apple'), ascii(0x0110, 'iPhone 15 Pro'), short(0x0112, 6)],
  [
    ascii(0x9003, '2026:11:14 10:32:05'),
    ratios(0x829a, [1, 120]),
    ratios(0x829d, [178, 100]),
    short(0x8827, 64),
    short(0xa405, 24),
    short(0x9209, 16),
    [0x9204, 10, 1, [...be32(0xffffffff), ...be32(3)]],
    ascii(0x9011, '+01:00'),
  ],
  [
    ascii(1, 'N'),
    ratios(2, [52, 1], [9, 1], [18, 1]),
    ascii(3, 'W'),
    ratios(4, [5, 1], [30, 1], [0, 1]),
    [5, 1, 1, [1]],
    ratios(6, [32, 10]),
  ],
)
/** The start of the table of brightness at quality 50 is the standard itself. */
// prettier-ignore
const HALF = [
  16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
  26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
  95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
]
const jpeg = (table: number[], ...more: number[][]): Uint8Array =>
  new Uint8Array([
    0xff,
    0xd8,
    ...more.flat(),
    ...segment(0xdb, [0, ...table]),
    ...segment(0xc0, [8, ...be16(3024), ...be16(4032), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...segment(0xda, [0]),
  ])

describe('what a photo says about itself', () => {
  it('reads the size and quality of a JPEG', () => {
    expect(readPhoto(jpeg(HALF))).toMatchObject({
      format: 'JPEG',
      width: 4032,
      height: 3024,
      bits: 8,
      quality: 50,
      complete: true,
    })
    // As every program makes it for 90 and for 100.
    const ninety = HALF.map((n) => Math.floor((n * 20 + 50) / 100))
    expect(readPhoto(jpeg(ninety))?.quality).toBe(90)
    expect(readPhoto(jpeg(HALF.map(() => 1)))?.quality).toBe(100)
  })

  it('reads the camera, and the size as it is shown', () => {
    const file = readPhoto(jpeg(HALF, segment(0xe1, [...chars('Exif\0\0'), ...camera])))
    expect(file).toMatchObject({ width: 3024, height: 4032 })
    expect(file?.camera).toMatchObject({
      device: 'Apple iPhone 15 Pro',
      takenAt: new Date(2026, 10, 14, 10, 32, 5).getTime(),
      exposure: 1 / 120,
      aperture: 1.78,
      iso: 64,
      focal: 24,
    })
    expect(file?.camera?.place?.lat).toBeCloseTo(52.155)
    expect(file?.camera?.place?.lng).toBeCloseTo(-5.5)
  })

  it('reads what is behind More details', () => {
    const name = [...'Display P3'].flatMap((c) => be16(c.charCodeAt(0)))
    const profile = [
      ...Array<number>(128).fill(0),
      ...be32(1),
      ...chars('desc'),
      ...be32(144),
      ...be32(28 + name.length),
      ...[...chars('mluc'), ...be32(0), ...be32(1), ...be32(12), ...chars('enUS')],
      ...[...be32(name.length), ...be32(28), ...name],
    ]
    const file = readPhoto(
      jpeg(
        HALF,
        segment(0xe0, [...chars('JFIF\0'), 1, 1, 1, ...be16(72), ...be16(72), 0, 0]),
        segment(0xe1, [...chars('Exif\0\0'), ...camera]),
        segment(0xe2, [...chars('ICC_PROFILE\0'), 1, 1, ...profile]),
      ),
    )
    expect(file).toMatchObject({
      profile: 'Display P3',
      density: 72,
      chroma: '4:2:0',
      colors: 'full',
      encoding: 'baseline',
      extra: { flash: false, zone: '+01:00', altitude: -3.2 },
    })
    expect(file?.extra?.bias).toBeCloseTo(-1 / 3)
  })

  it('survives a file that is damaged anywhere', () => {
    const whole = jpeg(HALF, segment(0xe1, [...chars('Exif\0\0'), ...camera]))
    for (let i = 0; i < whole.length; i++) {
      expect(() => readPhoto(whole.subarray(0, i))).not.toThrow()
      const bad = whole.slice()
      bad[i] = 255
      expect(() => readPhoto(bad)).not.toThrow()
    }
    expect(readPhoto(whole.subarray(0, 40))?.complete).toBeUndefined()
  })

  it('reads PNG, WebP and GIF', () => {
    const png = [0x89, ...chars('PNG\r\n'), 0x1a, 10, ...be32(13), ...chars('IHDR')]
    expect(
      readPhoto(new Uint8Array([...png, ...be32(800), ...be32(600), 8, 6, 0, 0, 0, ...be32(0)])),
    ).toMatchObject({
      format: 'PNG',
      lossless: true,
      width: 800,
      height: 600,
      bits: 8,
      alpha: true,
    })
    const webp = [...chars('RIFF'), 0, 0, 0, 0, ...chars('WEBPVP8X'), 10, 0, 0, 0]
    expect(readPhoto(new Uint8Array([...webp, 0, 0, 0, 0, 0x1f, 3, 0, 0x57, 2, 0]))).toMatchObject({
      format: 'WebP',
      width: 800,
      height: 600,
    })
    expect(
      readPhoto(new Uint8Array([...chars('GIF89a'), 32, 3, 88, 2, ...Array<number>(8).fill(0)])),
    ).toMatchObject({ format: 'GIF', width: 800, height: 600, animated: undefined })
    expect(readPhoto(new Uint8Array(chars('just some words of text')))).toBeNull()
  })

  it('writes short and long exposures', () => {
    expect(shutter(1 / 120, String)).toBe('1/120')
    expect(shutter(2.5, String)).toBe('2.5')
  })
})

describe('reading only the start', () => {
  afterEach(() => vi.unstubAllGlobals())
  const answer = (status: number, headers: Record<string, string>) =>
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response(new Uint8Array(20), { status, headers })),
    )
  const size = async (): Promise<number> =>
    (await readHead('photo', new AbortController().signal)).size

  it('knows the size of the whole file', async () => {
    answer(206, { 'content-range': 'bytes 0-19/5000000' })
    expect(await size()).toBe(5_000_000)
    answer(200, {})
    expect(await size()).toBe(20)
    answer(404, {})
    await expect(size()).rejects.toThrow('404')
  })
})

describe('the details beside a photo', () => {
  const photo: Attachment = {
    id: 'p',
    kind: 'image',
    mime: 'image/jpeg',
    name: '',
    url: '/v1/media/p',
    size: 2_516_582,
    width: 4032,
    height: 3024,
  }
  const text = (file: ReturnType<typeof readPhoto>): string =>
    renderToStaticMarkup(createElement(PhotoFacts, { attachment: photo, file })).replace(
      /<[^>]+>/g,
      ' ',
    )

  it('shows what is known before the file is read', () => {
    const shown = text(null)
    for (const part of ['JPEG', '2.4 MB', '4032 × 3024', '12.2 megapixels'])
      expect(shown).toContain(part)
    for (const part of ['Name', 'Quality', 'Camera', 'camera data'])
      expect(shown).not.toContain(part)
  })
  it('has more for who wants it', () => {
    const shown = renderToStaticMarkup(
      createElement(MoreFacts, {
        attachment: { ...photo, id: 'ab'.repeat(32) },
        size: photo.size,
        file: { format: 'JPEG', profile: 'Display P3', extra: { flash: false, bias: 0 } },
      }),
    ).replace(/<[^>]+>/g, ' ')
    for (const part of ['2,516,582 bytes', '4:3', '1.65 bits', '34.1 × 25.6 cm', 'Display P3'])
      expect(shown).toContain(part)
    for (const part of ['ab'.repeat(32), '0 EV', 'Flash']) expect(shown).toContain(part)
    expect(shown).not.toContain('Altitude')
    expect(ratioOf(1080, 1920)).toBe('9:16')
    expect(ratioOf(1000, 563)).toBe('1.78:1')
  })
  it('only says that there is no camera data when all of it was read', () => {
    expect(text({ format: 'JPEG', quality: 82, complete: true })).toContain('no camera data')
    expect(text({ format: 'JPEG', quality: 82 })).not.toContain('no camera data')
    expect(text({ format: 'JPEG', quality: 82 })).toContain('About 82 out of 100')
  })
})
