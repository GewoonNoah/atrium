import { isOwnSoundId, loadOwnSounds, ownSounds, toWav, type OwnSoundId } from './ownSounds'

type Tone = 'soft' | 'pop' | 'bell'
/** A sound of Atrium, or one of your own (lib/ownSounds.ts). */
export type SoundId = Tone | 'none' | OwnSoundId

export const SOUNDS: { id: SoundId; label: string }[] = [
  { id: 'soft', label: 'Soft' },
  { id: 'pop', label: 'Pop' },
  { id: 'bell', label: 'Bell' },
  { id: 'none', label: 'No sound' },
]

/** Notes of each sound: frequency in Hz, start and length in seconds. */
const NOTES: Record<Tone, [number, number, number][]> = {
  soft: [
    [587, 0, 0.22],
    [880, 0.09, 0.32],
  ],
  pop: [[440, 0, 0.09]],
  bell: [
    [1319, 0, 0.7],
    [1976, 0, 0.45],
  ],
}

const RATE = 22_050
/** Notifications closer together than this share one sound. */
const MIN_GAP_MS = 250

const players = new Map<SoundId, HTMLAudioElement>()
let lastPlayed = 0

/** The tones as a 16 bit mono WAV: each note fades in fast and out slowly. */
export function renderSound(
  notes: [number, number, number][],
  loud = 0.12,
): Uint8Array<ArrayBuffer> {
  const seconds = Math.max(...notes.map(([, at, length]) => at + length))
  const count = Math.ceil(seconds * RATE)
  const samples = new Float32Array(count)
  const attack = 0.012
  for (let i = 0; i < count; i += 1) {
    let value = 0
    for (const [frequency, at, length] of notes) {
      const t = i / RATE - at
      if (t < 0 || t >= length) continue
      const volume =
        t < attack
          ? (loud / 1200) * 1200 ** (t / attack)
          : loud * (1 / 1200) ** ((t - attack) / (length - attack))
      value += volume * Math.sin(2 * Math.PI * frequency * t)
    }
    samples[i] = value
  }
  return toWav(samples, RATE)
}

function start(id: SoundId, sound: () => Blob): void {
  const player = players.get(id) ?? new Audio(URL.createObjectURL(sound()))
  players.set(id, player)
  player.currentTime = 0
  void player.play().catch(() => undefined)
}

function playTone(id: SoundId): void {
  // Another computer can have chosen a sound that is not here: of a newer Atrium, or its own.
  const notes = Object.hasOwn(NOTES, id) ? NOTES[id as Tone] : NOTES.soft
  start(id, () => new Blob([renderSound(notes)], { type: 'audio/wav' }))
}

async function playOwn(id: OwnSoundId): Promise<void> {
  const find = (): Blob | undefined => ownSounds().find((s) => s.id === id)?.blob
  if (!find()) await loadOwnSounds()
  const sound = find()
  if (sound) start(id, () => sound)
  // Not kept under its own id: it can still be added or put back.
  else playTone('soft')
}

/**
 * Plays a short sound; those of Atrium are made here, so they need no files. An audio element and
 * not an AudioContext: creating a context waits for the audio device and froze the window for 300 ms.
 */
export function playSound(id: SoundId): void {
  if (id === 'none') return
  const now = performance.now()
  if (lastPlayed && now - lastPlayed < MIN_GAP_MS) return
  lastPlayed = now
  // One that is still going, as your own can take seconds, makes place for this one.
  for (const player of players.values()) player.pause()
  if (isOwnSoundId(id)) void playOwn(id)
  else playTone(id)
}

/** A phone that rings here, and the tone while it rings at the other side. The last note is silence. */
const RINGS: Record<'in' | 'out', [number, number, number][]> = {
  in: [
    [659, 0, 0.5],
    [784, 0.16, 0.5],
    [988, 0.32, 0.8],
    [659, 0.9, 0.5],
    [784, 1.06, 0.5],
    [988, 1.22, 0.9],
    [0, 0, 3.4],
  ],
  out: [
    [425, 0, 1.4],
    [0, 0, 4],
  ],
}

/** Rings until the answer is called. A browser can refuse the sound before the first click. */
export function ring(kind: 'in' | 'out'): () => void {
  const wav = renderSound(RINGS[kind], kind === 'in' ? 0.3 : 0.1)
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }))
  const player = new Audio(url)
  player.loop = true
  void player.play().catch(() => undefined)
  return () => {
    player.pause()
    URL.revokeObjectURL(url)
  }
}
