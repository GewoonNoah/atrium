import { VIDEO, type Frame } from './frames'

const FPS = 20
const BIT_RATE = 700_000
const LEAST_BIT_RATE = 150_000
/** A whole picture this often, for when one got lost and nobody noticed. */
const KEY_EVERY_MS = 5000
/** Text has to stay sharp, and matters more than how smoothly it moves. */
const SCREEN_FPS = 15
const SCREEN_BIT_RATE = 1_500_000
const LEAST_SCREEN_BIT_RATE = 250_000
/** A screen on which nothing moves gives no pictures, but who joins late still has to see it. */
const SCREEN_AGAIN_MS = 1000
/** What fits in level 3.1 of the codec, in blocks of 16 × 16. */
const MOST_BLOCKS = 3600

/** Constrained Baseline, which every phone shows. 3.1 is enough up to 1280 × 720. */
const CODEC = 'avc1.42E01F'

// Not in the types of TypeScript yet, and not in every browser.
declare const MediaStreamTrackProcessor:
  (new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> }) | undefined

/** Whether this browser can send its camera through the core. */
export async function canEncode(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false
  try {
    return !!(await VideoEncoder.isConfigSupported(config(640, 480, BIT_RATE))).supported
  } catch {
    return false
  }
}

const config = (
  width: number,
  height: number,
  bitrate: number,
  screen = false,
): VideoEncoderConfig => ({
  codec: CODEC,
  width,
  height,
  bitrate,
  framerate: screen ? SCREEN_FPS : FPS,
  latencyMode: 'realtime',
  avc: { format: 'annexb' },
})

/** The largest even size with the same shape that the codec takes. */
export function fit(width: number, height: number): { width: number; height: number } {
  const blocks = (scale: number): number =>
    Math.ceil((width * scale) / 16) * Math.ceil((height * scale) / 16)
  let scale = Math.min(1, Math.sqrt((MOST_BLOCKS * 256) / (width * height)))
  while (blocks(scale) > MOST_BLOCKS) scale *= 0.995
  const even = (size: number): number => Math.max(2, Math.floor(size * scale) & ~1)
  return { width: even(width), height: even(height) }
}

/**
 * How many bits a second the line takes. It goes down as soon as pictures get lost, and slowly up
 * again: a picture that is less sharp is better than one that stands still.
 */
export class Pace {
  rate: number
  private changed = -Infinity
  private asked: number[] = []

  constructor(
    private most: number,
    private least: number,
  ) {
    this.rate = most
  }

  /** Pictures did not fit on the line. One hiccup drops more of them, so it counts once a second. */
  slow(now: number): void {
    if (now - this.changed < 1000 && this.rate < this.most) return
    this.changed = now
    this.rate = Math.max(this.least, Math.round(this.rate * 0.7))
  }

  /** The other side misses a picture. That is normal at the start, but not over and over. */
  missed(now: number): void {
    if (now - (this.asked.at(-1) ?? -Infinity) < 500) return
    this.asked = [...this.asked.filter((t) => now - t < 10_000), now]
    if (this.asked.length < 3) return
    this.asked = []
    this.slow(now)
  }

  sent(now: number): void {
    if (this.rate === this.most || now - this.changed < 5000) return
    this.changed = now
    this.rate = Math.min(this.most, Math.round(this.rate * 1.2))
  }
}

export interface Camera {
  /** The next picture has to be a whole one. */
  key(): void
  /** The line did not take the last ones. */
  slow(): void
  close(): void
}

/** Turns the camera or a screen into pieces of H.264. `failed` is called when that stops working. */
export function sendCamera(
  track: MediaStreamTrack,
  send: (frame: Frame) => void,
  failed: () => void,
  screen = false,
): Camera {
  const fps = screen ? SCREEN_FPS : FPS
  let closed = false
  let wantKey = true
  let keyAt = 0
  let last = 0
  let before = 0
  let size = ''
  let rate = 0
  const pace = screen
    ? new Pace(SCREEN_BIT_RATE, LEAST_SCREEN_BIT_RATE)
    : new Pace(BIT_RATE, LEAST_BIT_RATE)
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      const took = before ? Math.round((chunk.timestamp - before) / 1000) : 1000 / fps
      before = chunk.timestamp
      send({
        kind: VIDEO,
        key: chunk.type === 'key',
        stamp: Math.max(1, Math.min(1000, took)),
        data,
      })
    },
    error: (error) => {
      if (closed) return
      console.error('The camera could not be sent', error)
      close()
      failed()
    },
  })

  const encode = (frame: VideoFrame): void => {
    const now = performance.now()
    last = now
    pace.sent(now)
    // The codec only takes even sizes.
    const width = frame.displayWidth & ~1
    const height = frame.displayHeight & ~1
    const next = `${width}x${height}`
    if (size !== next || rate !== pace.rate) {
      encoder.configure(config(width, height, pace.rate, screen))
      if (size !== next) wantKey = true
      size = next
      rate = pace.rate
    }
    const keyFrame = wantKey || now - keyAt > KEY_EVERY_MS
    if (keyFrame) keyAt = now
    wantKey = false
    encoder.encode(frame, { keyFrame })
    frame.close()
  }

  // A little early is fine; without the slack a camera of 30 a second ends up at 15.
  const early = (): boolean => performance.now() - last < 1000 / fps - 8
  // The computer cannot keep up: leave one out instead of getting behind.
  const busy = (): boolean => closed || encoder.state === 'closed' || encoder.encodeQueueSize > 2

  // The last picture of a screen stays here: made smaller, and to send once more.
  const kept = screen ? new OffscreenCanvas(2, 2) : null
  const ctx = kept?.getContext('2d', { alpha: false })
  let drawn = false
  const encodeKept = (): void => {
    if (!kept || !drawn || busy()) return
    encode(new VideoFrame(kept, { timestamp: Math.round(performance.now() * 1000) }))
  }

  const take = (frame: VideoFrame): void => {
    if (!kept || !ctx) return busy() || early() ? frame.close() : encode(frame)
    const { width, height } = fit(frame.displayWidth, frame.displayHeight)
    if (kept.width !== width || kept.height !== height) {
      kept.width = width
      kept.height = height
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(frame, 0, 0, width, height)
    frame.close()
    drawn = true
    if (!early()) encodeKept()
  }

  const again = kept
    ? setInterval(() => {
        if (performance.now() - last >= SCREEN_AGAIN_MS / 2) encodeKept()
      }, SCREEN_AGAIN_MS)
    : undefined
  const stop = read(track, take)
  const close = (): void => {
    if (closed) return
    closed = true
    clearInterval(again)
    stop()
    if (encoder.state !== 'closed') encoder.close()
  }
  return {
    key() {
      pace.missed(performance.now())
      wantKey = true
    },
    slow() {
      pace.slow(performance.now())
      wantKey = true
    },
    close,
  }
}

/** Gives every picture of the camera or screen; the taker closes it. */
export function read(track: MediaStreamTrack, take: (frame: VideoFrame) => void): () => void {
  if (typeof MediaStreamTrackProcessor !== 'undefined') {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader()
    void (async () => {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        take(value)
      }
    })().catch(() => undefined)
    return () => void reader.cancel().catch(() => undefined)
  }
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([track])
  void video.play().catch(() => undefined)
  const timer = setInterval(() => {
    if (video.readyState >= 2 && video.videoWidth > 0)
      take(new VideoFrame(video, { timestamp: Math.round(performance.now() * 1000) }))
  }, 1000 / FPS)
  return () => {
    clearInterval(timer)
    video.srcObject = null
  }
}

/** The codec as the stream itself names it, from its first settings (SPS). Null without those. */
export function codecOf(data: Uint8Array): string | null {
  for (let i = 0; i + 6 < data.length; i += 1) {
    if (data[i] || data[i + 1] || data[i + 2] !== 1 || ((data[i + 3] ?? 0) & 0x1f) !== 7) continue
    const hex = [...data.subarray(i + 4, i + 7)].map((b) => b.toString(16).padStart(2, '0'))
    return `avc1.${hex.join('')}`
  }
  return null
}

export interface Screen {
  show(frame: Frame): void
  close(): void
}

/** Shows the pictures of the other person on a canvas. */
export function openScreen(canvas: HTMLCanvasElement): Screen {
  const ctx = canvas.getContext('2d')
  let decoder: VideoDecoder | null = null
  let codec = ''
  let time = 0
  const drop = (): void => {
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = null
  }
  const open = (name: string): void => {
    drop()
    codec = name
    const mine = new VideoDecoder({
      output: (picture) => {
        if (canvas.width !== picture.displayWidth || canvas.height !== picture.displayHeight) {
          canvas.width = picture.displayWidth
          canvas.height = picture.displayHeight
        }
        ctx?.drawImage(picture, 0, 0)
        picture.close()
      },
      // The next whole picture starts a new one.
      error: () => {
        if (decoder === mine) decoder = null
      },
    })
    mine.configure({ codec: name, optimizeForLatency: true })
    decoder = mine
  }
  return {
    show(frame) {
      if (typeof VideoDecoder === 'undefined') return
      if (frame.key) {
        const name = codecOf(frame.data)
        if (name && (!decoder || name !== codec)) open(name)
      }
      if (!decoder) return
      // Behind for more than a second: wait for the next whole picture.
      if (decoder.decodeQueueSize > 30) return drop()
      time += Math.max(1, frame.stamp) * 1000
      try {
        decoder.decode(
          new EncodedVideoChunk({
            type: frame.key ? 'key' : 'delta',
            timestamp: time,
            data: frame.data,
          }),
        )
      } catch {
        drop()
      }
    },
    close: drop,
  }
}
