import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoiceAnswer, VoiceTurn } from '@/api/types'

/** Hands-free in a browser: with the cloud, and not with the computer of somebody. */

vi.mock('./web', () => ({ isWebVersion: true }))

let alwaysOn = true
let key = true
const showToast = vi.fn()
const voiceTurn = vi.fn(async (_turn: VoiceTurn): Promise<VoiceAnswer> => ({
  say: 'Nothing new.',
  end: false,
  ask: '',
}))
const setHandsfree = vi.fn(async (_patch: object) => ({ lang: 'en', cloud: true }))
const voiceJobs = vi.fn(async () => ({ jobs: [] }))
const state = () => ({
  health: { always_on: alwaysOn },
  prefs: { aiModel: 'a-model', transcribeModel: 'an-ear' },
  showToast,
})

vi.mock('@/api/session', () => ({
  getClient: () => ({ voiceTurn, setHandsfree, voiceJobs, handsfreeJobs: voiceJobs }),
}))
vi.mock('@/store', () => ({ useStore: { getState: state } }))
vi.mock('./cloudKeys', () => ({ inCloud: async () => key }))

const spoken: { text: string; voice: string | undefined }[] = []
const voice = (name: string, localService: boolean) => ({
  name,
  voiceURI: name,
  lang: 'en-US',
  localService,
  default: !localService,
})
let voices = [voice('Google US English', false), voice('Samantha', true)]
class Utterance {
  voice?: { name: string }
  rate = 1
  lang = ''
  onend?: () => void
  onerror?: () => void
  constructor(readonly text: string) {}
}
const speechSynthesis = {
  getVoices: () => voices,
  addEventListener: () => undefined,
  cancel: () => undefined,
  speak: (u: Utterance) => {
    if (u.text) spoken.push({ text: u.text, voice: u.voice?.name })
    queueMicrotask(() => u.onend?.())
  },
}
vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
vi.stubGlobal('speechSynthesis', speechSynthesis)
vi.stubGlobal('window', { speechSynthesis })
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined })

const { useHands } = await import('./handsfree')
const { NO_EAR } = await import('./voiceText')
const hands = useHands.getState

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  spoken.length = 0
  alwaysOn = true
  key = false
  voices = [voice('Google US English', false), voice('Samantha', true)]
})
afterEach(() => {
  if (hands().on) hands().toggle()
  vi.useRealTimers()
})

describe('hands-free in a browser', () => {
  it('sends the time zone and the models along, because the cloud does not know them', async () => {
    hands().send('what is new')
    await vi.advanceTimersByTimeAsync(3000)
    expect(voiceTurn.mock.calls[0]![0]).toMatchObject({
      text: 'what is new',
      client: expect.stringMatching(/^tab-/),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      ai_model: 'a-model',
      transcribe_model: 'an-ear',
    })
  })

  it('answers out loud without an AI key, and says why it cannot listen', async () => {
    hands().send('what is new')
    await vi.advanceTimersByTimeAsync(3000)
    expect(spoken.map((s) => s.text).join(' ')).toContain('Nothing new.')
    expect(hands().problem).toBe(NO_EAR)
  })

  it('only talks with a voice of the device itself', async () => {
    hands().send('what is new')
    await vi.advanceTimersByTimeAsync(3000)
    expect(new Set(spoken.map((s) => s.voice))).toEqual(new Set(['Samantha']))

    hands().toggle()
    spoken.length = 0
    voices = [voice('Google US English', false)]
    hands().send('what is new')
    await vi.advanceTimersByTimeAsync(3000)
    expect(spoken).toEqual([])
  })

  it('does nothing with the chats of a computer', async () => {
    alwaysOn = false
    hands().toggle()
    hands().send('what is new')
    await hands().connected()
    await vi.advanceTimersByTimeAsync(3000)
    expect(hands().on).toBe(false)
    expect(showToast).toHaveBeenCalledOnce()
    expect(voiceTurn).not.toHaveBeenCalled()
    expect(setHandsfree).not.toHaveBeenCalled()
  })

  it('does not start by itself', async () => {
    hands().choose({ auto: true })
    await hands().connected()
    expect(setHandsfree).toHaveBeenCalledWith(expect.objectContaining({ ai_model: 'a-model' }))
    expect(hands().on).toBe(false)
  })
})
