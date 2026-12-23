import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Attachment, Chat, Message } from '@/api/types'

const setTranscript = vi.fn(async () => ({}))
const transcribe = vi.fn(async (_url: string) => ' Tot straks. ')
const state = {
  prefs: { voiceText: true },
  soloKey: null as string | null,
  chats: {} as Record<string, Chat>,
}
vi.mock('@/api/session', () => ({
  getClient: () => ({ setTranscript, mediaUrl: (url: string) => `http://core${url}` }),
}))
vi.mock('@/store', () => ({ useStore: { getState: () => state } }))
vi.mock('./ai', () => ({
  transcribe: (url: string) => transcribe(url),
  bridgeError: (_e: unknown, fallback: string) => fallback,
}))

const { autoText, jobKey, makeText, textOf, useVoiceText, waiting, wordsOf } =
  await import('./voiceText')

const voice = (over: Partial<Attachment> = {}): Attachment => ({
  id: 'v1',
  kind: 'audio',
  mime: 'audio/ogg',
  name: '',
  voice: true,
  url: '/v1/media/v1',
  ...over,
})
const message = (id: string, ...attachments: Attachment[]): Message =>
  ({ id, chat_id: 'c1', timestamp: Date.now(), text: '', attachments }) as unknown as Message
const chat = (kind: string): Chat => ({ id: 'c1', kind }) as unknown as Chat

beforeEach(() => {
  vi.clearAllMocks()
  state.chats = { c1: chat('dm') }
  useVoiceText.setState({ model: { status: 'none' }, jobs: {} })
})

describe('waiting', () => {
  const now = Date.now()
  it('takes new voice messages without a text', () => {
    expect(waiting(message('m', voice()), chat('group'), now)).toHaveLength(1)
  })
  it('leaves the rest alone', () => {
    const none = (m: Message, c: Chat | undefined = chat('dm')): void =>
      expect(waiting(m, c, now)).toEqual([])
    none(message('m', voice({ transcript: '' })))
    none(message('m', voice({ voice: false })))
    none(message('m', voice({ state: 'queued' })))
    none({ ...message('m', voice()), timestamp: now - 8 * 24 * 60 * 60 * 1000 })
    none(message('m', voice()), chat('channel'))
    expect(waiting(message('m', voice()), undefined, now)).toEqual([])
  })
})

it('keeps the text with the message', async () => {
  const m = message('m1', voice())
  await makeText(m, m.attachments[0]!)
  expect(transcribe).toHaveBeenCalledWith('http://core/v1/media/v1')
  expect(setTranscript).toHaveBeenCalledWith('m1', 'v1', 'Tot straks.')
  expect(useVoiceText.getState().jobs[jobKey(m, m.attachments[0]!)]).toEqual({
    state: 'done',
    text: 'Tot straks.',
  })
})

it('says what went wrong, and goes on with the next one', async () => {
  transcribe.mockRejectedValueOnce(new Error('Too busy'))
  const [a, b] = [message('m2', voice()), message('m3', voice())]
  void makeText(a, a.attachments[0]!)
  await makeText(b, b.attachments[0]!)
  const { jobs } = useVoiceText.getState()
  expect(jobs[jobKey(a, a.attachments[0]!)]).toEqual({ state: 'error', error: 'Too busy' })
  expect(jobs[jobKey(b, b.attachments[0]!)]?.state).toBe('done')
})

it('does the one you ask for before those that wait', async () => {
  const [a, b, c] = [message('q1', voice()), message('q2', voice()), message('q3', voice())]
  void makeText(a, a.attachments[0]!, true)
  void makeText(b, b.attachments[0]!, true)
  void makeText(c, c.attachments[0]!, true)
  expect(useVoiceText.getState().jobs[jobKey(c, c.attachments[0]!)]).toMatchObject({ queued: true })
  await makeText(c, c.attachments[0]!)
  const order = (setTranscript.mock.calls as unknown as [string][]).map(([id]) => id)
  expect(order).toEqual(['q1', 'q3', 'q2'])
})

it('keeps no text that a model made of silence', async () => {
  transcribe.mockResolvedValueOnce('Ondertiteld door Amara.org')
  expect(await textOf('http://core/x')).toBe('')
})

it('never sends a voice message to a service by itself', () => {
  autoText(message('m4', voice()))
  expect(transcribe).not.toHaveBeenCalled()
  expect(useVoiceText.getState().jobs).toEqual({})
})

it('shows what is said where the text of a message goes', () => {
  expect(wordsOf(message('m', voice({ transcript: 'Hoi' })))).toBe('Hoi')
  expect(wordsOf({ ...message('m', voice({ transcript: 'Hoi' })), text: 'Kijk' })).toBe('Kijk')
  expect(wordsOf(message('m', voice()))).toBe('')
})
