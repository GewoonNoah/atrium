import { localDb } from './localDb'

/**
 * Sounds of your own for new messages, kept in this browser or app. The settings only have the id
 * of the one that is on, so another device plays its usual sound instead.
 */
export type OwnSoundId = `own-${string}`

export interface OwnSound {
  id: OwnSoundId
  /** The name of the file, without what comes after the dot. */
  name: string
  blob: Blob
}

export const MAX_OWN_SOUNDS = 12
/** A longer one is cut off: it is a sign that something came in, not a song. */
export const MAX_SECONDS = 10
/** Of the file that is chosen. All of it is unpacked in memory, also what is cut off. */
const MAX_FILE_BYTES = 20 * 1024 * 1024
const RATE = 44_100
const FADE_SECONDS = 0.4
/** Files are often as loud as they can be, which is a fright beside the sounds of Atrium. */
const LOUDEST = 0.4

const run = localDb('atrium-sounds', 'sounds')

let sounds: readonly OwnSound[] = []
const listeners = new Set<() => void>()

function show(next: OwnSound[]): void {
  // The id starts with the time, so the oldest is first.
  sounds = next.sort((a, b) => (a.id < b.id ? -1 : 1))
  listeners.forEach((l) => l())
}

export const isOwnSoundId = (value: unknown): value is OwnSoundId =>
  typeof value === 'string' && /^own-[a-z0-9]{6,20}$/.test(value)

export const ownSounds = (): readonly OwnSound[] => sounds

export function onOwnSounds(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export async function loadOwnSounds(): Promise<void> {
  const stored = await run<{ id: unknown; name: unknown; blob: unknown }[]>('readonly', (s) =>
    s.getAll(),
  )
  if (!stored) return
  show(
    stored.flatMap(({ id, name, blob }) =>
      isOwnSoundId(id) && blob instanceof Blob ? [{ id, name: String(name), blob }] : [],
    ),
  )
}

/** Samples between -1 and 1 as a 16 bit mono WAV, which every browser plays. */
export function toWav(samples: Float32Array, rate: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.round(value * 32_767), true))
  return bytes
}

/** One channel of at most MAX_SECONDS, not louder than LOUDEST. Null when there is nothing to hear. */
export function trimSound(channels: readonly Float32Array[], rate: number): Float32Array | null {
  const whole = channels[0]?.length ?? 0
  const count = Math.min(whole, MAX_SECONDS * rate)
  const out = new Float32Array(count)
  let peak = 0
  for (let i = 0; i < count; i += 1) {
    let sum = 0
    for (const channel of channels) sum += channel[i] ?? 0
    const value = sum / channels.length
    out[i] = value
    peak = Math.max(peak, Math.abs(value))
  }
  if (peak < 0.001) return null
  const volume = Math.min(1, LOUDEST / peak)
  const fade = whole > count ? FADE_SECONDS * rate : 0
  return out.map((v, i) => v * volume * (fade ? Math.min(1, (count - 1 - i) / fade) : 1))
}

async function convert(file: Blob): Promise<Blob> {
  if (file.size > MAX_FILE_BYTES) throw new Error('This sound file is too large')
  let audio: AudioBuffer
  try {
    // An offline one does not wait for the audio device, and brings every file to the same rate.
    audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await file.arrayBuffer())
  } catch {
    throw new Error('This sound could not be read')
  }
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i))
  const samples = trimSound(channels, audio.sampleRate)
  if (!samples) throw new Error('There is nothing to hear in this file')
  return new Blob([toWav(samples, audio.sampleRate)], { type: 'audio/wav' })
}

/** Stores a sound, or puts one back that was removed. */
export async function keepOwnSound(sound: OwnSound): Promise<void> {
  const stored = await run('readwrite', (s) => s.put({ ...sound }, sound.id))
  if (stored === undefined) throw new Error('This sound could not be saved')
  show([...sounds.filter((s) => s.id !== sound.id), sound])
}

export async function addOwnSound(file: File): Promise<OwnSoundId> {
  if (sounds.length >= MAX_OWN_SOUNDS) throw new Error('Remove a sound first to add more')
  const blob = await convert(file)
  const random = Math.random().toString(36).slice(2, 7)
  const id: OwnSoundId = `own-${Date.now().toString(36)}${random}`
  const name = file.name.replace(/\.[^.]*$/, '').trim() || file.name
  await keepOwnSound({ id, name: [...name].slice(0, 60).join(''), blob })
  return id
}

export async function removeOwnSound(id: OwnSoundId): Promise<void> {
  await run('readwrite', (s) => s.delete(id))
  show(sounds.filter((s) => s.id !== id))
}

export async function clearOwnSounds(): Promise<void> {
  await run('readwrite', (s) => s.clear())
}
