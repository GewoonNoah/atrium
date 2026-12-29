import { expect, it } from 'vitest'
import { isOwnSoundId, MAX_SECONDS, toWav, trimSound } from './ownSounds'

const RATE = 1000
const tone = (seconds: number, loud: number): Float32Array =>
  Float32Array.from({ length: seconds * RATE }, (_, i) => (i % 2 ? loud : -loud))
const peak = (samples: Float32Array): number =>
  samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0)

it('makes a loud file softer and leaves a soft one as it is', () => {
  expect(peak(trimSound([tone(1, 1)], RATE)!)).toBeCloseTo(0.4)
  expect(peak(trimSound([tone(1, 0.1)], RATE)!)).toBeCloseTo(0.1)
})

it('keeps a short sound whole, and fades out a long one', () => {
  const short = trimSound([tone(2, 0.2)], RATE)!
  expect(short).toHaveLength(2 * RATE)
  expect(Math.abs(short.at(-1)!)).toBeCloseTo(0.2)
  const long = trimSound([tone(60, 0.2)], RATE)!
  expect(long).toHaveLength(MAX_SECONDS * RATE)
  expect(Math.abs(long.at(-1)!)).toBe(0)
})

it('makes one channel of two', () => {
  const left = tone(1, 0.2)
  expect(peak(trimSound([left, new Float32Array(left.length)], RATE)!)).toBeCloseTo(0.1)
})

it('says when there is nothing to hear', () => {
  expect(trimSound([new Float32Array(RATE)], RATE)).toBeNull()
  expect(trimSound([], RATE)).toBeNull()
})

it('writes the samples in a WAV file', () => {
  const bytes = toWav(Float32Array.of(0, 1, -1), RATE)
  const view = new DataView(bytes.buffer)
  expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF')
  expect(view.getUint32(40, true)).toBe(6)
  expect([44, 46, 48].map((at) => view.getInt16(at, true))).toEqual([0, 32_767, -32_767])
})

it('knows its own ids', () => {
  expect(isOwnSoundId('own-mb3k2x1qab12c')).toBe(true)
  expect(isOwnSoundId('own-')).toBe(false)
  expect(isOwnSoundId('soft')).toBe(false)
})
