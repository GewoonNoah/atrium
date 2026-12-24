import frames from '@/lib/mic.worklet.js?url&no-inline'
import { AUDIO, type Frame } from './frames'
import player from './player.worklet.js?url&no-inline'

const RATE = 16_000

export function toPcm(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const out = new DataView(new ArrayBuffer(samples.length * 2))
  samples.forEach((v, i) => out.setInt16(i * 2, Math.max(-1, Math.min(1, v)) * 32_767, true))
  return new Uint8Array(out.buffer)
}

export function fromPcm(data: Uint8Array): Float32Array {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return Float32Array.from(
    { length: data.length >> 1 },
    (_, i) => view.getInt16(i * 2, true) / 32_768,
  )
}

export interface Sound {
  play(frame: Frame): void
  close(): void
}

/** The sound of a call that goes through the core: the microphone in, the other person out. */
export async function openSound(mic: MediaStream, send: (frame: Frame) => void): Promise<Sound> {
  const audio = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' })
  try {
    await Promise.all([audio.audioWorklet.addModule(frames), audio.audioWorklet.addModule(player)])
    const input = new AudioWorkletNode(audio, 'atrium-frames', { channelCount: 1 })
    const output = new AudioWorkletNode(audio, 'atrium-player', {
      numberOfInputs: 0,
      outputChannelCount: [1],
    })
    input.port.onmessage = ({ data }: MessageEvent<Float32Array>) =>
      send({ kind: AUDIO, stamp: 0, data: toPcm(data) })
    // It makes no sound itself, but only what is connected runs.
    audio.createMediaStreamSource(mic).connect(input).connect(audio.destination)
    output.connect(audio.destination)
    await audio.resume()
    return {
      play(frame) {
        const samples = fromPcm(frame.data)
        output.port.postMessage(samples, [samples.buffer])
      },
      close() {
        input.port.onmessage = null
        void audio.close()
      },
    }
  } catch (error) {
    void audio.close()
    throw error
  }
}
