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
/** What the window of the app on the computer does. */
let computer: Record<string, unknown> = { ai: true, hear: true }
const webWindow = vi.fn(async (call: string, _data?: object): Promise<unknown> => {
  if (call === 'can') return computer
  return { text: call === 'hear' ? 'what is new' : '{"kind":"news"}' }
})
const answerVoice = vi.fn(async (_id: string, _answer: object) => undefined)
const state = () => ({
  health: { always_on: alwaysOn },
  prefs: { aiModel: 'a-model', transcribeModel: 'an-ear', aiUrl: 'https://ai' },
  showToast,
})

vi.mock('@/api/session', () => ({
  getClient: () => ({
    voiceTurn,
    setHandsfree,
    voiceJobs,
    handsfreeJobs: voiceJobs,
    webWindow,
    answerVoice,
  }),
}))
vi.mock('@/store', () => ({ useStore: { getState: state } }))
vi.mock('./cloudKeys', () => ({ inCloud: async () => key, useCloudKeys: () => null }))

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
const { canHear, NO_EAR, samplesOfWav, textOfSaid, wavOf } = await import('./voiceText')
const { useHome } = await import('./home')
const hands = useHands.getState

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  spoken.length = 0
  alwaysOn = true
  key = false
  computer = { ai: true, hear: true }
  useHome.setState({ mail: 'away', window: null })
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

describe('hands-free in a browser without a key in the cloud', () => {
  const at = (window: string): void => useHome.setState({ mail: 'off', window })

  it('lets the computer hear, unless its Atrium is too old or has no ear', async () => {
    expect(await canHear()).toBe(false)
    computer = { ai: true, speech: true }
    at('old')
    expect(await canHear()).toBe(false)
    computer = { ai: true, hear: true }
    at('desk')
    expect(await canHear()).toBe(true)

    expect(await textOfSaid(new Float32Array(160), 'en')).toBe('what is new')
    expect(webWindow).toHaveBeenLastCalledWith('hear', {
      language: 'en',
      audio: expect.any(String),
    })
  })

  it('waits a moment while the page still looks for the computer', async () => {
    useHome.setState({ mail: 'looking', window: null })
    const hears = canHear()
    await vi.advanceTimersByTimeAsync(1000)
    at('late')
    expect(await hears).toBe(true)
  })

  it('asks the AI of the computer for the cloud, only in the page that talks', async () => {
    at('desk')
    hands().send('something odd')
    await vi.advanceTimersByTimeAsync(3000)
    const turn = voiceTurn.mock.calls[0]![0]
    expect(turn.helper).toBe(true)

    const ask = { id: 'q1', call: 'ai' as const, data: { instruction: 'Rules', text: 'odd' } }
    await hands().asked({ ...ask, client: 'tab-other' })
    expect(answerVoice).not.toHaveBeenCalled()
    await hands().asked({ ...ask, client: turn.client })
    expect(webWindow).toHaveBeenLastCalledWith('ai', {
      instruction: 'Rules',
      text: 'odd',
      soon: false,
    })
    expect(answerVoice).toHaveBeenCalledWith('q1', { result: { text: '{"kind":"news"}' } })

    webWindow.mockRejectedValueOnce(new Error('Claude Code is not signed in.'))
    await hands().asked({ ...ask, client: turn.client })
    expect(answerVoice).toHaveBeenLastCalledWith('q1', { error: 'Claude Code is not signed in.' })
  })

  it('reads back the recording that it sends', () => {
    const back = samplesOfWav(wavOf(Float32Array.of(0, 0.5, -1)))
    expect([...back].map((v) => Math.round(v * 100) / 100)).toEqual([0, 0.5, -1])
  })
})
