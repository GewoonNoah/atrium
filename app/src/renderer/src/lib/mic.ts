import { chosenMic, openMic } from './micChoice'
import worklet from './mic.worklet.js?url&no-inline'

/**
 * The microphone of hands-free. It stays open between two sentences, because opening one takes up to
 * a second and the first word would be lost. A few seconds after the last one it closes.
 */

export const SAMPLE_RATE = 16_000
export const FRAME_MS = 50
/** The microphone sign of the system goes off this long after Atrium stopped listening. */
const LINGER_MS = 4000
/** Kept while the last sentence is still being understood. */
const KEPT_FRAMES = 30

export interface Listener {
  frame(samples: Float32Array): void
  /** Headphones that are taken out or run empty. */
  lost(): void
}

interface Mic {
  close(): void
  /** Another microphone was connected or taken out, so the next sentence opens a new one. */
  old: boolean
  /** What was chosen when it opened. */
  choice: string
}

let mic: Promise<Mic> | null = null
let listener: Listener | null = null
let kept: Float32Array[] = []
let closing: ReturnType<typeof setTimeout> | undefined

async function open(): Promise<Mic> {
  const choice = chosenMic()
  const stream = await openMic({
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  })
  const audio = new AudioContext({ sampleRate: SAMPLE_RATE })
  try {
    await audio.audioWorklet.addModule(worklet)
    const frames = new AudioWorkletNode(audio, 'atrium-frames', { channelCount: 1 })
    frames.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      if (listener) listener.frame(data)
      else kept = [...kept, data].slice(-KEPT_FRAMES)
    }
    // It makes no sound itself, but only what is connected runs.
    audio.createMediaStreamSource(stream).connect(frames).connect(audio.destination)
    await audio.resume()
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop())
    void audio.close()
    throw e
  }
  const changed = (): void => void (self.old = true)
  const self: Mic = {
    old: false,
    choice,
    close() {
      navigator.mediaDevices.removeEventListener('devicechange', changed)
      stream.getTracks().forEach((t) => t.stop())
      void audio.close()
    },
  }
  navigator.mediaDevices.addEventListener('devicechange', changed)
  stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    closeMic()
    listener?.lost()
  })
  return self
}

export function closeMic(): void {
  clearTimeout(closing)
  const last = mic
  mic = null
  kept = []
  // One that never opened has nothing to close.
  void last?.then((m) => m.close()).catch(() => undefined)
}

/**
 * Gives every piece of sound to one listener, until it lets go. `before` is what was heard since the
 * last one did. Rejects when there is no microphone.
 */
export async function holdMic(
  next: Listener,
): Promise<{ release(): void; before: Float32Array[] }> {
  clearTimeout(closing)
  if (mic) {
    const last = await mic.catch(() => null)
    if (!last || last.old || last.choice !== chosenMic()) closeMic()
  }
  mic ??= open()
  const mine = mic
  try {
    await mine
  } catch (e) {
    if (mic === mine) mic = null
    throw e
  }
  clearTimeout(closing)
  listener = next
  const before = kept
  kept = []
  return {
    before,
    release() {
      if (listener !== next) return
      listener = null
      clearTimeout(closing)
      closing = setTimeout(closeMic, LINGER_MS)
    },
  }
}
