import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import { message } from '@/testing/fixtures'

// The store reads these while it is created, and these tests run without a browser.
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })

const askAi = vi.fn<(instruction: string, text: string) => Promise<string>>()
vi.mock('./ai', () => ({ askAi }))
const {
  askMessages,
  isLocalService,
  MAX_SENT,
  NothingFound,
  pieces,
  plainWords,
  rank,
  readPlan,
  transcript,
} = await import('./ask')

describe('the plan', () => {
  it('reads what the service answers, also with text around it', () => {
    const plan = readPlan(
      'Sure!\n```json\n{"words": ["verhuizing", "from:\\"x\\"", 3], "from": "Sanne", "after": "2026-11-01", "before": "soon"}\n```',
      'q',
    )
    expect(plan).toEqual({
      words: ['verhuizing', 'from  x'],
      from: 'Sanne',
      after: '2026-11-01',
      before: undefined,
    })
  })

  it('falls back to the words of the question', () => {
    expect(readPlan('no idea', 'Wat spraken we af over de verhuizing?').words).toEqual([
      'spraken',
      'verhuizing',
    ])
    expect(readPlan('{"words": []}', 'When is the dentist?').words).toEqual(['dentist'])
    expect(plainWords('Hoe?')).toEqual([])
  })
})

describe('what goes along', () => {
  it('puts messages that more words found first', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id, i) => message(id, { timestamp: i, text: id }))
    expect(rank([[a!, b!], [a!, c!], [message('n', { kind: 'notice' })]]).map((m) => m.id)).toEqual(
      ['a', 'c', 'b'],
    )
  })

  it('stays under its limits', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      message(`m${i}`, { text: 'x'.repeat(2000), timestamp: i }),
    )
    const { text, sources } = transcript(many)
    expect(sources.size).toBeLessThanOrEqual(MAX_SENT)
    expect(text.length).toBeLessThan(26_000)
    expect(text.startsWith('[1] ')).toBe(true)
  })
})

describe('an answer', () => {
  const said = message('m1', { text: 'We move on Friday', chat_id: 'c1', chat_title: 'Sanne' })
  let search: ReturnType<typeof vi.fn>

  beforeEach(() => {
    askAi.mockReset()
    search = vi.fn(async (q: string) => ({ messages: q.includes('from:') ? [] : [said] }))
    setClient({
      search,
      messages: vi.fn(async () => ({ messages: [said], has_more: false })),
    } as unknown as AtriumClient)
  })

  it('looks again without a name that finds nothing, and links to the message', async () => {
    askAi.mockResolvedValueOnce('{"words": ["move"], "from": "Nobody"}')
    askAi.mockResolvedValueOnce('On Friday [1]. [9]')
    const answer = await askMessages('When do we move?')
    expect(search.mock.calls.map(([q]) => q as string)).toEqual(['move from:"Nobody"', 'move'])
    expect(answer.sent).toBe(1)
    expect(pieces(answer)).toEqual(['On Friday ', { n: 1, message: { ...said } }, '. [9]'])
    expect(askAi.mock.calls[1]?.[1]).toContain('We move on Friday')
  })

  it('sends no messages when nothing was found', async () => {
    search.mockResolvedValue({ messages: [] })
    askAi.mockResolvedValueOnce('{"words": ["move"]}')
    await expect(askMessages('When?')).rejects.toBeInstanceOf(NothingFound)
    expect(askAi).toHaveBeenCalledTimes(1)
  })

  it('reads several numbers in one', () => {
    const sources = new Map([
      [1, said],
      [2, said],
    ])
    expect(pieces({ text: 'Yes [1, 2]', sources, sent: 2 })).toHaveLength(3)
  })
})

describe('the service', () => {
  it('knows one on this computer', () => {
    expect(isLocalService('http://localhost:11434/v1')).toBe(true)
    expect(isLocalService('http://127.0.0.1:1234/v1')).toBe(true)
    expect(isLocalService('https://api.openai.com/v1')).toBe(false)
    expect(isLocalService('https://localhost.evil.example/v1')).toBe(false)
    expect(isLocalService('nonsense')).toBe(false)
  })
})
