import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceAnswer, VoiceTurn } from '@/api/types'
import type { Listener } from './mic'
import type * as Speech from './speech'

/** A conversation with a pretended microphone, voice, speech model and core, on fake time. */

let listener: Listener | null = null
/** What the model makes of the sound: the last words that were said. */
let words = ''
let ready = true
let saying: { text: string; stop: () => void } | null = null
const answers: Partial<VoiceAnswer>[] = []
const voiceTurn = vi.fn(async (_turn: VoiceTurn): Promise<VoiceAnswer> => ({
  say: '',
  end: true,
  ask: '',
  ...answers.shift(),
}))
const closeMic = vi.fn()

vi.mock('@/api/session', () => ({ getClient: () => ({ voiceTurn }) }))
vi.mock('@/store', () => ({ useStore: { getState: () => ({}) } }))
vi.mock('./mic', () => ({
  FRAME_MS: 50,
  SAMPLE_RATE: 16_000,
  closeMic,
  holdMic: async (next: Listener) => {
    listener = next
    return { before: [], release: () => (listener = listener === next ? null : listener) }
  },
}))
const textOfSaid = vi.fn(async (_samples: Float32Array) => {
  const now = words
  await new Promise((r) => setTimeout(r, 100))
  return now
})
vi.mock('./voiceText', () => ({
  hereReady: () => ready,
  canHear: async () => true,
  warmSpeech: () => undefined,
  warmComputer: async () => undefined,
  textOfSaid,
}))
vi.mock('./speech', async (original) => ({
  ...(await original<typeof Speech>()),
  tone: () => undefined,
  hush: () => saying?.stop(),
  speak: (text: string) =>
    new Promise<void>((done) => {
      const timer = setTimeout(() => saying?.stop(), text.length * 60)
      saying = {
        text,
        stop() {
          clearTimeout(timer)
          saying = null
          done()
        },
      }
    }),
}))
vi.stubGlobal('window', { atrium: { aiHear: () => undefined } })
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

const { lendWindow, useHands } = await import('./handsfree')
const hands = useHands.getState

async function sound(level: number, ms: number): Promise<void> {
  for (let i = 0; i < ms; i += 50) {
    listener?.frame(new Float32Array(800).fill(level))
    await vi.advanceTimersByTimeAsync(50)
  }
}
/** Someone talks; gives after how many ms of silence the core heard it. */
async function person(text: string, ms = 600): Promise<number> {
  const before = voiceTurn.mock.calls.length
  words = text
  await sound(0.1, ms)
  for (let quiet = 0; quiet < 4000; quiet += 50) {
    if (voiceTurn.mock.calls.length > before) return quiet
    await sound(0.002, 50)
  }
  return Infinity
}
const heard = (): string[] => voiceTurn.mock.calls.map(([t]) => t.text)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  answers.length = 0
  ready = true
})
afterEach(() => {
  if (hands().on) hands().toggle()
  vi.useRealTimers()
})

describe('a conversation', () => {
  it('answers a short word at once, and works it out only once', async () => {
    answers.push({ say: 'Versturen?', ask: 'yes', end: false }, { end: true })
    hands().send('stuur dit')
    await sound(0.002, 1500)
    expect(hands().phase).toBe('listening')
    textOfSaid.mockClear()
    expect(await person('Ja.')).toBeLessThanOrEqual(500)
    expect(heard()).toEqual(['stuur dit', 'Ja.'])
    expect(textOfSaid).toHaveBeenCalledTimes(1)
  })

  it('works out the words of a service while it is still quiet', async () => {
    ready = false
    answers.push({ end: false }, { end: true })
    hands().send('hoi')
    await sound(0.002, 400)
    expect(await person('Volgende')).toBeLessThanOrEqual(700)
    expect(textOfSaid).toHaveBeenCalledTimes(1)
  })

  it('waits for the rest of a sentence', async () => {
    answers.push({ end: false })
    hands().send('hoi')
    await sound(0.002, 400)
    words = 'Stuur Sanne dat'
    await sound(0.1, 600)
    await sound(0.002, 1300)
    expect(heard()).toEqual(['hoi'])
    await person('Stuur Sanne dat ik later kom')
    expect(heard()).toEqual(['hoi', 'Stuur Sanne dat ik later kom'])
  })

  it('stops talking when someone says something for it, and does that', async () => {
    answers.push({ say: 'Sanne zegt: '.padEnd(400, 'kun je de sleutels meenemen '), end: true })
    hands().send('wat is er nieuw')
    await sound(0.002, 1000)
    expect(hands().phase).toBe('speaking')
    await person('sleutels meenemen')
    expect(saying).not.toBeNull()
    await person('Volgende')
    expect(saying).toBeNull()
    expect(heard()).toEqual(['wat is er nieuw', 'Volgende'])
  })

  it('never takes a yes before the question is over', async () => {
    answers.push({ say: 'Naar Sanne: '.padEnd(200, 'tot zo '), ask: 'yes', end: false })
    hands().send('stuur dit')
    await sound(0.002, 500)
    expect(await person('Ja')).toBe(Infinity)
    expect(saying).not.toBeNull()
    expect(heard()).toEqual(['stuur dit'])
  })

  it('does not listen while it talks without the speech model', async () => {
    ready = false
    answers.push({ say: 'x'.repeat(100), end: true })
    hands().send('hoi')
    await sound(0.002, 500)
    expect(hands().phase).toBe('speaking')
    expect(listener).toBeNull()
  })

  it('lends the window, and turns off after the goodbye', async () => {
    const act = vi.fn()
    lendWindow({ now: () => ({ commands: [{ id: 'dark', label: 'Dark' }], chat: 'c1' }), act })
    answers.push({ run: 'dark', end: false }, { run: 'hands-off', say: 'Tot zo.', end: true })
    hands().send('donker')
    await sound(0.002, 400)
    expect(voiceTurn.mock.calls[0]![0]).toMatchObject({ chat: 'c1', commands: [{ id: 'dark' }] })
    expect(act).toHaveBeenCalledTimes(1)
    await person('zet handsfree uit')
    await sound(0.002, 1500)
    expect(hands().on).toBe(false)
    expect(act).toHaveBeenCalledTimes(1)
    expect(closeMic).toHaveBeenCalled()
  })
})
