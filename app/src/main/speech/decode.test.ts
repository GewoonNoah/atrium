import { describe, expect, it } from 'vitest'
import {
  SAMPLE_RATE,
  joinPieces,
  leanTo,
  leanToCommands,
  notLatin,
  parseVocab,
  splitAtSilence,
  walk,
} from './decode'

describe('splitAtSilence', () => {
  it('leaves a short recording whole', () => {
    expect(splitAtSilence(new Float32Array(SAMPLE_RATE * 12))).toHaveLength(1)
    expect(splitAtSilence(new Float32Array(0))).toHaveLength(1)
  })

  it('cuts in the pause and loses nothing', () => {
    const samples = new Float32Array(SAMPLE_RATE * 70).fill(0.5)
    samples.fill(0, SAMPLE_RATE * 6, SAMPLE_RATE * 7)
    const parts = splitAtSilence(samples)
    expect(parts.length).toBeGreaterThan(2)
    expect(parts[0]!.length).toBeGreaterThanOrEqual(SAMPLE_RATE * 6)
    expect(parts[0]!.length).toBeLessThanOrEqual(SAMPLE_RATE * 7)
    expect(parts[1]!.length).toBeLessThanOrEqual(SAMPLE_RATE * 16)
    expect(parts.every((p) => p.length <= SAMPLE_RATE * 30)).toBe(true)
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(samples.length)
  })
})

it('makes words of pieces', () => {
  const vocab = parseVocab('<unk> 0\n▁Ha 1\nllo 2\n▁daar 3\n<blk> 4\n')
  expect(vocab).toHaveLength(5)
  expect(joinPieces([0, 1, 2, 3].map((i) => vocab[i]!))).toBe('Hallo daar')
})

it('knows which pieces are in another alphabet', () => {
  expect(notLatin(['<unk>', '▁één', '▁С', 'топ', '.', '7', 'λ', '<blk>'])).toEqual([2, 3, 6])
})

describe('walk', () => {
  /** Scores for three pieces (2 is blank) and steps of 0 to 2 moments. */
  const scores = (piece: number, ahead: number): Float32Array => {
    const s = new Float32Array(6)
    s[piece] = 1
    s[3 + ahead] = 1
    return s
  }

  it('follows the steps and only keeps the state of a piece', async () => {
    const seen: [number, number, number][] = []
    const plan = [scores(0, 0), scores(1, 2), scores(2, 0), scores(0, 1)]
    const found = await walk(4, 2, 0, async (frame, last, state) => {
      seen.push([frame, last, state])
      return { scores: plan[seen.length - 1]!, state: state + 1 }
    })
    expect(found).toEqual([0, 1, 0])
    expect(seen).toEqual([
      [0, 2, 0],
      [0, 0, 1],
      [2, 1, 2],
      [3, 1, 2],
    ])
  })

  it('ends when the model repeats itself', async () => {
    const found = await walk(2, 2, null, async () => ({ scores: scores(0, 0), state: null }))
    expect(found).toHaveLength(20)
  })
})

it('helps commands and names together, and not every word with the same first letter', () => {
  const vocab = ['▁V', '▁v', '▁Vol', 'gende', '▁Mi', 'chan', '▁file', '<blk>']
  const lean = leanToCommands(['Michan van der Hoek'], vocab)
  const after = (found: number[]): number[] => {
    const s = new Float32Array(vocab.length)
    lean(s, found)
    return [...s]
  }
  expect(after([])).toEqual([0, 0, 2, 0, 1, 0, 0, 0])
  expect(after([2])[3]).toBe(4)
  expect(after([4])[5]).toBe(4)
})

describe('leanTo', () => {
  const vocab = ['▁Mi', 'chel', 'chan', 'n', '▁maar', '.', '<blk>']
  const lean = leanTo(['Michan van der Hoek'], vocab, 1, 4)
  const after = (found: number[], scores = [0, 0, 0, 0, 0, 0, 0]): number[] => {
    const s = new Float32Array(scores)
    lean(s, found)
    return [...s]
  }

  it('helps a name to start, and to go on', () => {
    expect(after([])).toEqual([1, 0, 0, 0, 0, 0, 0])
    expect(after([4, 0])).toEqual([1, 0, 4, 0, 0, 0, 0])
  })

  it('leaves a word that is no name, and a name that is over', () => {
    expect(after([4])).toEqual([1, 0, 0, 0, 0, 0, 0])
    expect(after([0, 2])).toEqual([1, 0, 0, 0, 0, 0, 0])
    expect(after([0, 1])).toEqual([1, 0, 0, 0, 0, 0, 0])
  })
})
