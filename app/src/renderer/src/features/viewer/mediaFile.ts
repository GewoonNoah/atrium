import { readHead } from './photoFile'

/** What a video, sound or document says about itself, without what is in it. */
export interface MediaFile {
  format?: string
  /** In seconds. */
  length?: number
  video?: { codec: string; width?: number; height?: number; fps?: number }
  sound?: { codec: string; rate?: number; channels?: number }
  takenAt?: number
  device?: string
  software?: string
  place?: { lat: number; lng: number }
}

/** What the service worker of the browser version gives at once is more than this. */
const PIECE = 1024 * 1024
/** The index of a video of hours is a few MB. */
const MOST_INDEX = 8 * PIECE

type Read = (from: number, to: number) => Promise<Uint8Array>

/** Reads the start of a file, and of a video its index, which can be at the end. */
export async function readMedia(
  url: string,
  signal: AbortSignal,
): Promise<{ size: number; file: MediaFile }> {
  const { head, size } = await readHead(url, signal)
  const read: Read = async (from, to) => {
    if (to <= head.length) return head.subarray(from, to)
    const data = new Uint8Array(to - from)
    for (let at = from; at < to; at += PIECE) {
      const end = Math.min(to, at + PIECE)
      const response = await fetch(url, {
        headers: { Range: `bytes=${at}-${end - 1}` },
        cache: 'no-store',
        signal,
      })
      if (response.status !== 206) throw new Error(`HTTP ${response.status}`)
      const part = new Uint8Array(await response.arrayBuffer())
      if (part.length !== end - at) throw new Error('A piece is missing')
      data.set(part, at - from)
    }
    return data
  }
  if (word(viewOf(head), 4) !== 'ftyp') return { size, file: readStart(head) }
  const file: MediaFile = { format: /^qt/.test(word(viewOf(head), 8)) ? 'MOV' : 'MP4' }
  const index = await findIndex(read, size)
  if (index) readIndex(index, file)
  return { size, file }
}

const viewOf = (data: Uint8Array): DataView =>
  new DataView(data.buffer, data.byteOffset, data.byteLength)

/** Four letters, or fewer at the end of the file. */
const word = (view: DataView, at: number, length = 4): string =>
  String.fromCharCode(
    ...new Uint8Array(
      view.buffer,
      view.byteOffset + Math.min(at, view.byteLength),
      Math.max(0, Math.min(length, view.byteLength - at)),
    ),
  )

/** A file from a stranger can be damaged: what was read before that still counts. */
function careful(work: () => void): void {
  try {
    work()
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
}

/** Sounds and PDFs, which say it in their first bytes. */
export function readStart(head: Uint8Array): MediaFile {
  const view = viewOf(head)
  const file: MediaFile = {}
  careful(() => {
    const start = word(view, 0)
    if (start === '%PDF') file.format = `PDF ${/^\d\.\d/.exec(word(view, 5, 3))?.[0] ?? ''}`.trim()
    else if (start === 'OggS') {
      file.format = 'Ogg'
      const at = 27 + view.getUint8(26)
      if (word(view, at, 8) === 'OpusHead')
        // It always plays at 48 kHz, whatever was recorded.
        file.sound = { codec: 'Opus', channels: view.getUint8(at + 9), rate: 48_000 }
      else if (word(view, at + 1, 6) === 'vorbis')
        file.sound = {
          codec: 'Vorbis',
          channels: view.getUint8(at + 11),
          rate: view.getUint32(at + 12, true),
        }
    } else if (start === 'RIFF' && word(view, 8) === 'WAVE') wave(view, file)
    else if (start === 'fLaC') {
      file.format = 'FLAC'
      const packed = view.getUint32(18)
      const rate = packed >>> 12
      file.sound = { codec: 'FLAC', rate, channels: ((packed >>> 9) & 7) + 1 }
      const samples = (view.getUint8(21) & 15) * 2 ** 32 + view.getUint32(22)
      if (rate && samples) file.length = samples / rate
    } else if (view.getUint32(0) === 0x1a45dfa3)
      file.format = word(view, 0, 64).includes('webm') ? 'WebM' : 'Matroska'
    else mp3(view, file)
  })
  return file
}

function wave(view: DataView, file: MediaFile): void {
  file.format = 'WAV'
  let perSecond = 0
  for (let at = 12; at + 8 <= view.byteLength;) {
    const kind = word(view, at)
    const length = view.getUint32(at + 4, true)
    if (kind === 'fmt ') {
      file.sound = {
        codec: view.getUint16(at + 8, true) === 1 ? 'PCM' : 'WAV',
        channels: view.getUint16(at + 10, true),
        rate: view.getUint32(at + 12, true),
      }
      perSecond = view.getUint32(at + 16, true)
    } else if (kind === 'data') {
      if (perSecond) file.length = length / perSecond
      return
    }
    at += 8 + length + (length % 2)
  }
}

function mp3(view: DataView, file: MediaFile): void {
  let at = 0
  // Names and a picture come first; their size has 7 bits in each byte.
  if (word(view, 0, 3) === 'ID3')
    at =
      10 +
      ((view.getUint8(6) << 21) |
        (view.getUint8(7) << 14) |
        (view.getUint8(8) << 7) |
        view.getUint8(9))
  else if (view.getUint8(0) !== 0xff) return
  if (at > 0) file.format = 'MP3'
  const frame = view.getUint32(at)
  const version = (frame >>> 19) & 3
  const rate = [44_100, 48_000, 32_000][(frame >>> 10) & 3]
  // Eleven bits that are always on, and layer 3.
  if (frame >>> 21 !== 0x7ff || ((frame >>> 17) & 3) !== 1 || version === 1 || !rate) return
  file.format = 'MP3'
  file.sound = {
    codec: 'MP3',
    rate: rate / (version === 3 ? 1 : version === 2 ? 2 : 4),
    channels: ((frame >>> 6) & 3) === 3 ? 1 : 2,
  }
}

interface Box {
  type: string
  from: number
  end: number
}

/** The boxes inside a part of an MP4 or MOV. */
function boxes(view: DataView, from: number, end: number): Box[] {
  const found: Box[] = []
  for (let at = from; at + 8 <= end;) {
    const length = view.getUint32(at)
    const wide = length === 1
    const size = wide ? Number(view.getBigUint64(at + 8)) : length || end - at
    if (size < (wide ? 16 : 8) || at + size > end) break
    found.push({ type: word(view, at + 4), from: at + (wide ? 16 : 8), end: at + size })
    at += size
  }
  return found
}

/** Goes from box to box, without reading the pictures and sound between them. */
async function findIndex(read: Read, size: number): Promise<Uint8Array | null> {
  let at = 0
  for (let i = 0; i < 50 && at + 16 <= size; i++) {
    const view = viewOf(await read(at, at + 16))
    const wide = view.getUint32(0) === 1
    const length = wide ? Number(view.getBigUint64(8)) : view.getUint32(0) || size - at
    if (length < 8 || at + length > size) return null
    if (word(view, 4) === 'moov')
      return length > MOST_INDEX ? null : read(at + (wide ? 16 : 8), at + length)
    at += length
  }
  return null
}

const VIDEO: Record<string, string | undefined> = {
  ...{ avc1: 'H.264', avc3: 'H.264', hvc1: 'H.265 (HEVC)', hev1: 'H.265 (HEVC)' },
  ...{ dvh1: 'Dolby Vision', dvhe: 'Dolby Vision', av01: 'AV1', vp09: 'VP9', vp08: 'VP8' },
  ...{ mp4v: 'MPEG-4', apcn: 'ProRes 422', apch: 'ProRes 422 HQ', ap4h: 'ProRes 4444' },
}
const SOUND: Record<string, string | undefined> = {
  ...{ mp4a: 'AAC', Opus: 'Opus', alac: 'Apple Lossless', fLaC: 'FLAC', '.mp3': 'MP3' },
  ...{ 'ac-3': 'Dolby Digital', 'ec-3': 'Dolby Digital Plus', samr: 'AMR', sawb: 'AMR-WB' },
  ...{ sowt: 'PCM', twos: 'PCM', lpcm: 'PCM' },
}

/** Counted from 1904. */
const EPOCH = 2_082_844_800

function clockOf(view: DataView, { from }: Box): { made: number; seconds: number } {
  const late = view.getUint8(from) === 1
  const made = late ? Number(view.getBigUint64(from + 4)) : view.getUint32(from + 4)
  const scale = view.getUint32(from + (late ? 20 : 12))
  const length = late ? Number(view.getBigUint64(from + 24)) : view.getUint32(from + 16)
  return { made, seconds: scale ? length / scale : 0 }
}

/** The index of an MP4 or MOV: what is in it, and what a phone wrote about it. */
export function readIndex(data: Uint8Array, file: MediaFile): void {
  const view = viewOf(data)
  careful(() => {
    for (const box of boxes(view, 0, data.length)) {
      if (box.type === 'mvhd') {
        const { made, seconds } = clockOf(view, box)
        if (seconds) file.length = seconds
        // Many programs leave it empty, which is 1904.
        if (made > EPOCH) file.takenAt ??= (made - EPOCH) * 1000
      } else if (box.type === 'trak') careful(() => readTrack(view, box, file))
      else if (box.type === 'udta') {
        const parts = boxes(view, box.from, box.end)
        // Some programs that convert a video put the notes of the phone in here.
        const notes = parts.find((b) => b.type === 'meta')
        if (notes) careful(() => readNotes(view, notes, file))
        const place = parts.find((b) => b.type === '\xa9xyz')
        if (place) file.place ??= placeOf(word(view, place.from + 4, place.end - place.from - 4))
      } else if (box.type === 'meta') careful(() => readNotes(view, box, file))
    }
  })
}

function readTrack(view: DataView, track: Box, file: MediaFile): void {
  const inside = (box: Box | undefined, type: string): Box | undefined =>
    box && boxes(view, box.from, box.end).find((b) => b.type === type)
  const media = inside(track, 'mdia')
  const handler = inside(media, 'hdlr')
  const table = inside(inside(media, 'minf'), 'stbl')
  const kinds = inside(table, 'stsd')
  if (!handler || !kinds) return
  const kind = word(view, handler.from + 8)
  const entry = kinds.from + 8
  const code = word(view, entry + 4)
  if (kind === 'soun' && !file.sound) {
    file.sound = {
      codec: SOUND[code] ?? code.trim(),
      channels: view.getUint16(entry + 24) || undefined,
      rate: view.getUint32(entry + 32) >>> 16 || undefined,
    }
  } else if (kind === 'vide' && !file.video) {
    const [width, height] = [view.getUint16(entry + 32), view.getUint16(entry + 34)]
    const head = inside(track, 'tkhd')
    const matrix = head && head.from + (view.getUint8(head.from) === 1 ? 52 : 40)
    // A phone that was held upright only notes a quarter turn.
    const turned = !!matrix && view.getInt32(matrix) === 0 && view.getInt32(matrix + 4) !== 0
    file.video = {
      codec: VIDEO[code] ?? code.trim(),
      ...(turned ? { width: height, height: width } : { width, height }),
    }
    const [clock, times] = [inside(media, 'mdhd'), inside(table, 'stts')]
    if (!clock || !times) return
    let frames = 0
    for (let at = times.from + 8; at + 8 <= times.end; at += 8) frames += view.getUint32(at)
    const { seconds } = clockOf(view, clock)
    // One picture, such as the cover of a song, has no speed.
    if (seconds && frames > 1) file.video.fps = frames / seconds
  }
}

/** What an iPhone and other Apple programs add: names, each with a value. */
function readNotes(view: DataView, meta: Box, file: MediaFile): void {
  // In an MP4 four empty bytes come first, in a MOV they do not.
  const from = word(view, meta.from + 4) === 'hdlr' ? meta.from : meta.from + 4
  const parts = boxes(view, from, meta.end)
  const [keys, list] = [parts.find((b) => b.type === 'keys'), parts.find((b) => b.type === 'ilst')]
  if (!keys || !list) return
  const names = boxes(view, keys.from + 8, keys.end).map((b) => word(view, b.from, b.end - b.from))
  const notes = new Map<string, string>()
  for (const item of boxes(view, list.from, list.end)) {
    const value = boxes(view, item.from, item.end).find((b) => b.type === 'data')
    const name = names[view.getUint32(item.from - 4) - 1]
    if (!name || !value || value.end - value.from < 8) continue
    const start = view.byteOffset + value.from + 8
    const bytes = new Uint8Array(view.buffer, start, Math.min(value.end - value.from - 8, 200))
    notes.set(name.replace('com.apple.quicktime.', ''), new TextDecoder().decode(bytes))
  }
  file.device ??= [notes.get('make'), notes.get('model')].filter(Boolean).join(' ') || undefined
  file.software ??= notes.get('software')
  file.place ??= placeOf(notes.get('location.ISO6709') ?? '')
  const made = Date.parse(notes.get('creationdate') ?? '')
  if (made) file.takenAt = made
}

/** "+52.1550+005.3872/". */
function placeOf(text: string): MediaFile['place'] {
  const parts = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(text)
  const [lat, lng] = [Number(parts?.[1]), Number(parts?.[2])]
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng) ? { lat, lng } : undefined
}
