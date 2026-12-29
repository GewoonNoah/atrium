/** What a photo says about itself in its first part, before the pixels. */
export interface PhotoFile {
  format: string
  width?: number
  height?: number
  /** Bits for each color of a pixel. */
  bits?: number
  /** 1 to 100, worked out from how strongly a JPEG was compressed when it was last saved. */
  quality?: number
  lossless?: boolean
  colors?: 'gray' | 'full' | 'palette' | 'cmyk'
  /** How much of the color a JPEG keeps next to the brightness, such as "4:2:0". */
  chroma?: string
  encoding?: 'baseline' | 'progressive' | 'interlaced'
  /** The name of its color profile, such as "Display P3". */
  profile?: string
  /** Pixels per inch that the file asks for in print. */
  density?: number
  alpha?: boolean
  animated?: boolean
  camera?: CameraData
  extra?: ExtraData
  /** Everything before the pixels was read, so what is not here is not in the file. */
  complete?: boolean
}

export interface CameraData {
  device?: string
  lens?: string
  /** The clock of the camera, read as the time here: it seldom says in which time zone it was. */
  takenAt?: number
  /** In seconds. */
  exposure?: number
  aperture?: number
  iso?: number
  /** In millimeters, as on a 35 mm camera when the photo says so. */
  focal?: number
  software?: string
  place?: { lat: number; lng: number }
}

/** What few people look for, behind "More details". */
export interface ExtraData {
  /** Of the lens itself, in millimeters. */
  focal?: number
  /** Steps lighter or darker than the camera chose. */
  bias?: number
  program?: number
  metering?: number
  manualWhite?: boolean
  flash?: boolean
  zoom?: number
  /** In meters, negative below the sea. */
  altitude?: number
  /** Where the camera pointed, in degrees from the north. */
  direction?: number
  /** Such as "+01:00". */
  zone?: string
  editedAt?: number
  serial?: string
  artist?: string
  copyright?: string
}

/** Enough for everything before the pixels, also with a color profile and a small preview in it. */
export const HEAD = 256 * 1024

/** The first part of a photo and the size of the whole file. */
export async function readHead(
  url: string,
  signal: AbortSignal,
): Promise<{ head: Uint8Array; size: number }> {
  // The photo may be cached from an <img>, without the header that lets a script read it.
  const response = await fetch(url, {
    headers: { Range: `bytes=0-${HEAD - 1}` },
    cache: 'no-store',
    signal,
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const head = new Uint8Array(await response.arrayBuffer())
  const size = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]
  return { head, size: response.status === 206 && size ? Number(size) : head.length }
}

/** Reads the start of a photo. Null when it is not a kind that is known here. */
export function readPhoto(head: Uint8Array): PhotoFile | null {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const word = (at: number, length = 4): string =>
    String.fromCharCode(...head.subarray(at, at + length))
  if (view.byteLength < 16) return null
  if (view.getUint16(0) === 0xffd8) return jpeg(view, word)
  if (view.getUint32(0) === 0x89504e47) return png(view, word)
  if (word(0) === 'RIFF' && word(8) === 'WEBP') return webp(view, word)
  if (word(0, 3) === 'GIF')
    return {
      format: 'GIF',
      width: view.getUint16(6, true),
      height: view.getUint16(8, true),
      colors: 'palette',
      // The note that says how often it repeats, after the table of colors.
      animated: word(0, Math.min(1024, view.byteLength)).includes('NETSCAPE2.0') || undefined,
    }
  if (word(4) === 'ftyp') {
    const brand = word(8)
    if (brand === 'avif' || brand === 'avis') return { format: 'AVIF' }
    if (/^(hei|hev|mif1|msf1)/.test(brand)) return { format: 'HEIC' }
  }
  if (word(0, 2) === 'BM') return { format: 'BMP' }
  return null
}

type Word = (at: number, length?: number) => string

function jpeg(view: DataView, word: Word): PhotoFile {
  const file: PhotoFile = { format: 'JPEG' }
  let turned = false
  let at = 2
  while (at + 4 <= view.byteLength) {
    if (view.getUint8(at) !== 0xff) break
    const marker = view.getUint8(at + 1)
    // A marker may have more of these in front of it.
    if (marker === 0xff) {
      at++
      continue
    }
    // From here on there are pixels.
    if (marker === 0xda || marker === 0xd9) {
      file.complete = true
      break
    }
    const from = at + 4
    const end = at + 2 + view.getUint16(at + 2)
    if (end < from || end > view.byteLength) break
    if (marker === 0xdb) file.quality ??= qualityIn(view, from, end)
    else if (isFrame(marker) && end - from >= 5) {
      file.bits = view.getUint8(from)
      file.height = view.getUint16(from + 1)
      file.width = view.getUint16(from + 3)
      file.encoding = (marker & 3) === 2 ? 'progressive' : 'baseline'
      const parts = end - from > 5 ? view.getUint8(from + 5) : 0
      file.colors = parts === 1 ? 'gray' : parts === 3 ? 'full' : parts === 4 ? 'cmyk' : undefined
      if (parts === 3 && end - from >= 15) {
        const [first, second] = [view.getUint8(from + 7), view.getUint8(from + 10)]
        file.chroma = CHROMA[`${(first >> 4) / (second >> 4)}x${(first & 15) / (second & 15)}`]
      }
    } else if (marker === 0xe0 && word(from, 5) === 'JFIF\0' && end - from >= 12) {
      const unit = view.getUint8(from + 7)
      const density = view.getUint16(from + 8)
      if (unit === 1) file.density = density || undefined
      else if (unit === 2) file.density = Math.round(density * 2.54) || undefined
    } else if (marker === 0xe2 && word(from, 12) === 'ICC_PROFILE\0' && end - from > 14) {
      // A long profile is in pieces, and its name is in the first.
      if (view.getUint8(from + 12) === 1) file.profile = profileName(view, from + 14, end)
    } else if (marker === 0xe1 && word(from, 6) === 'Exif\0\0') {
      const exif = readExif(view, from + 6, end)
      file.camera ??= exif?.camera
      file.extra ??= exif?.extra
      turned ||= !!exif?.turned
    }
    at = end
  }
  if (turned) [file.width, file.height] = [file.height, file.width]
  return file
}

/** By how many pixels share one color, across and down. */
const CHROMA: Record<string, string | undefined> = {
  '1x1': '4:4:4',
  '2x1': '4:2:2',
  '2x2': '4:2:0',
  '4x1': '4:1:1',
  '1x2': '4:4:0',
}

/** The name in an ICC color profile. */
function profileName(view: DataView, from: number, end: number): string | undefined {
  const inside = (at: number, length: number): boolean => at >= from && at + length <= end
  if (!inside(from + 128, 4)) return undefined
  const count = Math.min(view.getUint32(from + 128), 100)
  for (let i = 0; i < count; i++) {
    const entry = from + 132 + i * 12
    if (!inside(entry, 12)) return undefined
    if (view.getUint32(entry) !== 0x64657363) continue // desc
    const at = from + view.getUint32(entry + 4)
    if (!inside(at, 28)) return undefined
    // In version 4 it is there for each language, in two bytes for each letter.
    const many = view.getUint32(at) === 0x6d6c7563 // mluc
    const start = many ? at + view.getUint32(at + 24) : at + 12
    const length = Math.min(view.getUint32(many ? at + 20 : at + 8), 200)
    if (!inside(start, length)) return undefined
    const bytes = new Uint8Array(view.buffer, view.byteOffset + start, length)
    const name = new TextDecoder(many ? 'utf-16be' : 'utf-8').decode(bytes)
    return name.split('\0')[0]!.trim() || undefined
  }
  return undefined
}

/** The part with the size: C0 to CF, except the three that are tables. */
const isFrame = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc

/** The table for brightness from the JPEG standard, at quality 50 and in the order of the file. */
// prettier-ignore
const STANDARD = [
  16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40,
  26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
  56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87,
  95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
]

function qualityIn(view: DataView, from: number, end: number): number | undefined {
  for (let at = from; at < end;) {
    const wide = view.getUint8(at) >> 4 ? 2 : 1
    const id = view.getUint8(at) & 15
    if (at + 1 + 64 * wide > end) return undefined
    if (id === 0) {
      const start = at + 1
      return closestQuality(
        STANDARD.map((_, i) =>
          wide === 2 ? view.getUint16(start + i * 2) : view.getUint8(start + i),
        ),
      )
    }
    at += 1 + 64 * wide
  }
  return undefined
}

/**
 * A JPEG does not keep its quality, only the table that came from it. This is the quality whose
 * table is the most like it: exact for most programs, close for cameras with tables of their own.
 */
function closestQuality(table: number[]): number {
  let best = 1
  let least = Infinity
  for (let quality = 1; quality <= 100; quality++) {
    const scale = quality < 50 ? 5000 / quality : 200 - quality * 2
    const off = STANDARD.reduce((sum, value, i) => {
      const made = Math.min(255, Math.max(1, Math.floor((value * Math.floor(scale) + 50) / 100)))
      return sum + Math.abs(made - table[i]!)
    }, 0)
    if (off < least) [best, least] = [quality, off]
  }
  return best
}

function png(view: DataView, word: Word): PhotoFile {
  const file: PhotoFile = { format: 'PNG', lossless: true }
  let at = 8
  while (at + 8 <= view.byteLength) {
    const length = view.getUint32(at)
    const kind = word(at + 4)
    const from = at + 8
    if (from + length > view.byteLength) break
    if (kind === 'IHDR' && length >= 13) {
      file.width = view.getUint32(from)
      file.height = view.getUint32(from + 4)
      // With a palette these bits are the number of a color, and the color itself has 8.
      const type = view.getUint8(from + 9)
      file.bits = type === 3 ? 8 : view.getUint8(from + 8)
      file.colors = type === 3 ? 'palette' : type === 0 || type === 4 ? 'gray' : 'full'
      file.alpha = type === 4 || type === 6
      if (view.getUint8(from + 12) === 1) file.encoding = 'interlaced'
    } else if (kind === 'tRNS') file.alpha = true
    else if (kind === 'acTL') file.animated = true
    else if (kind === 'sRGB') file.profile = 'sRGB'
    else if (kind === 'iCCP') {
      // The profile itself is compressed. Many programs only write "ICC profile" as its name.
      const name = word(from, Math.min(length, 80)).split('\0')[0]!.trim()
      if (name && !/^icc\b/i.test(name)) file.profile = name
    } else if (kind === 'pHYs' && length >= 9 && view.getUint8(from + 8) === 1)
      file.density = Math.round(view.getUint32(from) * 0.0254) || undefined
    else if (kind === 'eXIf') {
      const exif = readExif(view, from, from + length)
      file.camera = exif?.camera
      file.extra = exif?.extra
    }
    at = from + length + 4
  }
  return file
}

function webp(view: DataView, word: Word): PhotoFile {
  const file: PhotoFile = { format: 'WebP', bits: 8, colors: 'full' }
  const three = (at: number): number => view.getUint16(at, true) | (view.getUint8(at + 2) << 16)
  let at = 12
  while (at + 18 <= view.byteLength) {
    const kind = word(at)
    const length = view.getUint32(at + 4, true)
    const from = at + 8
    if (kind === 'VP8X') {
      file.width = three(from + 4) + 1
      file.height = three(from + 7) + 1
      file.alpha = (view.getUint8(from) & 0x10) !== 0
      file.animated = (view.getUint8(from) & 0x02) !== 0 || undefined
    } else if (kind === 'ICCP' && from + length <= view.byteLength) {
      file.profile = profileName(view, from, from + length)
    } else if (kind === 'VP8L') {
      const size = view.getUint32(from + 1, true)
      file.lossless = true
      file.alpha ??= ((size >>> 28) & 1) === 1
      file.width ??= (size & 0x3fff) + 1
      file.height ??= ((size >> 14) & 0x3fff) + 1
    } else if (kind === 'VP8 ') {
      file.chroma = '4:2:0'
      file.width ??= view.getUint16(from + 6, true) & 0x3fff
      file.height ??= view.getUint16(from + 8, true) & 0x3fff
    } else if (kind === 'EXIF' && from + length <= view.byteLength) {
      const start = word(from, 6) === 'Exif\0\0' ? from + 6 : from
      const exif = readExif(view, start, from + length)
      file.camera = exif?.camera
      file.extra = exif?.extra
    }
    at = from + length + (length % 2)
  }
  return file
}

type Tags = Map<number, { type: number; count: number; at: number }>

/** Bytes of one value, by its type. */
const WIDTHS: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }

/** It comes from strangers and can be damaged: whatever points outside of it counts as not there. */
function readExif(
  whole: DataView,
  from: number,
  end: number,
): { camera?: CameraData; extra?: ExtraData; turned: boolean } | null {
  const view = new DataView(whole.buffer, whole.byteOffset + from, end - from)
  if (view.byteLength < 8) return null
  const order = view.getUint16(0)
  if (order !== 0x4949 && order !== 0x4d4d) return null
  const little = order === 0x4949

  const tagsAt = (at: number | undefined): Tags => {
    const tags: Tags = new Map()
    if (!at || at + 2 > view.byteLength) return tags
    const count = view.getUint16(at, little)
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12
      if (entry + 12 > view.byteLength) break
      const type = view.getUint16(entry + 2, little)
      const values = view.getUint32(entry + 4, little)
      const bytes = (WIDTHS[type] ?? 0) * values
      const place = bytes > 4 ? view.getUint32(entry + 8, little) : entry + 8
      if (bytes > 0 && place + bytes <= view.byteLength)
        tags.set(view.getUint16(entry, little), { type, count: values, at: place })
    }
    return tags
  }
  const number = (tags: Tags, tag: number, nth = 0): number | undefined => {
    const it = tags.get(tag)
    if (!it || nth >= it.count) return undefined
    const at = it.at + nth * WIDTHS[it.type]!
    if (it.type === 3) return view.getUint16(at, little)
    if (it.type === 4) return view.getUint32(at, little)
    if (it.type === 1) return view.getUint8(at)
    if (it.type !== 5 && it.type !== 10) return undefined
    const value =
      it.type === 10
        ? view.getInt32(at, little) / view.getInt32(at + 4, little)
        : view.getUint32(at, little) / view.getUint32(at + 4, little)
    return Number.isFinite(value) ? value : undefined
  }
  const positive = (tags: Tags, tag: number): number | undefined => number(tags, tag) || undefined
  const text = (tags: Tags, tag: number): string | undefined => {
    const it = tags.get(tag)
    if (it?.type !== 2) return undefined
    const bytes = new Uint8Array(view.buffer, view.byteOffset + it.at, Math.min(it.count, 100))
    return new TextDecoder().decode(bytes).split('\0')[0]!.trim() || undefined
  }

  const main = tagsAt(view.getUint32(4, little))
  const shot = tagsAt(number(main, 0x8769))
  const gps = tagsAt(number(main, 0x8825))
  const degrees = (tag: number, ref: number, negative: string): number | undefined => {
    const [d, m, s] = [0, 1, 2].map((nth) => number(gps, tag, nth))
    if (d === undefined) return undefined
    const value = d + (m ?? 0) / 60 + (s ?? 0) / 3600
    return text(gps, ref) === negative ? -value : value
  }
  const lat = degrees(2, 1, 'S')
  const lng = degrees(4, 3, 'W')
  const known =
    lat !== undefined && lng !== undefined && Math.abs(lat) <= 90 && Math.abs(lng) <= 180

  const all: CameraData = {
    device: deviceName(text(main, 0x010f), text(main, 0x0110)),
    lens: text(shot, 0xa434),
    takenAt: cameraTime(text(shot, 0x9003)),
    exposure: positive(shot, 0x829a),
    aperture: positive(shot, 0x829d),
    iso: positive(shot, 0x8827),
    focal: positive(shot, 0xa405) ?? positive(shot, 0x920a),
    software: text(main, 0x0131),
    // Zero for both is what a camera writes that did not know where it was.
    place: known && (lat !== 0 || lng !== 0) ? { lat, lng } : undefined,
  }
  const flash = number(shot, 0x9209)
  const white = number(shot, 0xa403)
  const altitude = number(gps, 6)
  const zone = text(shot, 0x9011)
  const extra: ExtraData = {
    focal: positive(shot, 0x920a),
    bias: number(shot, 0x9204),
    program: positive(shot, 0x8822),
    metering: positive(shot, 0x9207),
    manualWhite: white === undefined ? undefined : white === 1,
    // The other bits say how: by itself, against red eyes.
    flash: flash === undefined ? undefined : (flash & 1) === 1,
    zoom: positive(shot, 0xa404),
    altitude: altitude !== undefined && number(gps, 5) === 1 ? -altitude : altitude,
    direction: number(gps, 17),
    zone: zone && /^[+-]\d\d:\d\d$/.test(zone) ? zone : undefined,
    editedAt: cameraTime(text(main, 0x0132)),
    serial: text(shot, 0xa431),
    artist: text(main, 0x013b),
    copyright: text(main, 0x8298),
  }
  const some = (data: object): boolean => Object.values(data).some((value) => value !== undefined)
  return {
    camera: some(all) ? all : undefined,
    extra: some(extra) ? extra : undefined,
    turned: (number(main, 0x0112) ?? 1) >= 5,
  }
}

/** "Canon" and "Canon EOS R6" is one name, "Apple" and "iPhone 15" are two. */
function deviceName(make?: string, model?: string): string | undefined {
  if (!make || !model) return model ?? make
  const brand = make.split(' ')[0]!.toLowerCase()
  return model.toLowerCase().startsWith(brand) ? model : `${make} ${model}`
}

/** "2026:11:14 10:32:05". */
function cameraTime(text?: string): number | undefined {
  const parts = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(text ?? '')
  if (!parts || Number(parts[1]) < 1900) return undefined
  const [y, mo, d, h, mi, s] = parts.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  return new Date(y, mo - 1, d, h, mi, s).getTime()
}

/** "1/120" for a short time and "2.5" for a long one, in seconds. */
export const shutter = (seconds: number, format: (n: number) => string): string =>
  seconds < 0.3 ? `1/${Math.round(1 / seconds)}` : format(seconds)
