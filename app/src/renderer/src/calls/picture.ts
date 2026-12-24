import { VIDEO, type Frame } from './frames'

const FPS = 20
const BIT_RATE = 700_000
/** A whole picture this often, for when one got lost and nobody noticed. */
const KEY_EVERY_MS = 5000

/** Constrained Baseline, which every phone shows. 3.1 is enough up to 1280 × 720. */
const CODEC = 'avc1.42E01F'

// Not in the types of TypeScript yet, and not in every browser.
declare const MediaStreamTrackProcessor:
  (new (init: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> }) | undefined

/** Whether this browser can send its camera through the core. */
export async function canEncode(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false
  try {
    return !!(await VideoEncoder.isConfigSupported(config(640, 480))).supported
  } catch {
    return false
  }
}

const config = (width: number, height: number): VideoEncoderConfig => ({
  codec: CODEC,
  width,
  height,
  bitrate: BIT_RATE,
  framerate: FPS,
  latencyMode: 'realtime',
  avc: { format: 'annexb' },
})

export interface Camera {
  /** The next picture has to be a whole one. */
  key(): void
  close(): void
}

/** Turns the camera into pieces of H.264. `failed` is called when that stops working. */
export function sendCamera(
  track: MediaStreamTrack,
  send: (frame: Frame) => void,
  failed: () => void,
): Camera {
  let closed = false
  let wantKey = true
  let keyAt = 0
  let last = 0
  let before = 0
  let size = ''
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      const took = before ? Math.round((chunk.timestamp - before) / 1000) : 1000 / FPS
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

  const take = (frame: VideoFrame): void => {
    const now = performance.now()
    // A little early is fine; without the slack a camera of 30 a second ends up at 15.
    if (closed || encoder.state === 'closed' || now - last < 1000 / FPS - 8) return frame.close()
    // The computer cannot keep up: leave one out instead of getting behind.
    if (encoder.encodeQueueSize > 2) return frame.close()
    last = now
    // The codec only takes even sizes.
    const width = frame.displayWidth & ~1
    const height = frame.displayHeight & ~1
    if (size !== `${width}x${height}`) {
      size = `${width}x${height}`
      encoder.configure(config(width, height))
      wantKey = true
    }
    const keyFrame = wantKey || now - keyAt > KEY_EVERY_MS
    if (keyFrame) keyAt = now
    wantKey = false
    encoder.encode(frame, { keyFrame })
    frame.close()
  }

  const stop = read(track, take)
  const close = (): void => {
    if (closed) return
    closed = true
    stop()
    if (encoder.state !== 'closed') encoder.close()
  }
  return { key: () => void (wantKey = true), close }
}

/** Gives every picture of the camera; the taker closes it. */
function read(track: MediaStreamTrack, take: (frame: VideoFrame) => void): () => void {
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
