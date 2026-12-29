import { describe, expect, it } from 'vitest'
import { SpeechGate, afterName, bestVoice, isNoise, parts } from './speech'

/** Feeds loudness, one value per 50 ms, and gives the last state. */
function feed(gate: SpeechGate, from: number, levels: number[]): { state: string; at: number } {
  let state = 'waiting'
  let at = from
  for (const level of levels) {
    at += 50
    state = gate.push(level, at)
    if (state === 'done' || state === 'silence') break
  }
  return { state, at }
}
const times = (level: number, n: number): number[] => Array.from({ length: n }, () => level)

describe('hearing', () => {
  it('ends after someone stopped talking, and not in a short pause', () => {
    const gate = new SpeechGate(0, 8000)
    const a = feed(gate, 0, [...times(0.004, 10), ...times(0.08, 20), ...times(0.004, 10)])
    expect(a.state).toBe('talking')
    const b = feed(gate, a.at, [...times(0.08, 10), ...times(0.004, 40)])
    expect(b.state).toBe('done')
  })

  it('does not take steady wind or one bang for a voice', () => {
    expect(feed(new SpeechGate(0, 3000), 0, times(0.011, 200)).state).toBe('silence')
    const bang = [...times(0.004, 10), 0.5, ...times(0.004, 100)]
    expect(feed(new SpeechGate(0, 3000), 0, bang).state).toBe('silence')
  })

  it('stops at some time, also in a noisy room', () => {
    expect(feed(new SpeechGate(0, 1000, 1200, 5000), 0, times(0.3, 400)).state).toBe('done')
  })

  it('hears the end of a sentence when it gets loud around someone', () => {
    const gate = new SpeechGate(0, 8000)
    const word = [0.12, 0.2, 0.15, 0.05, 0.18, 0.04]
    const said = Array.from({ length: 14 }, () => word).flat()
    const a = feed(gate, 0, [...times(0.004, 10), ...said])
    expect(a.state).toBe('talking')
    const b = feed(gate, a.at, times(0.04, 80))
    expect(b.state).toBe('done')
    expect(b.at - a.at).toBeLessThan(2500)
  })

  it('knows its name', () => {
    expect(afterName('Atrium, wat heb ik gemist?')).toBe('wat heb ik gemist?')
    expect(afterName('Hé Atrium!')).toBe('')
    expect(afterName('Adrium, stop.')).toBe('stop.')
    expect(afterName('In het atrium staat een boom')).toBeNull()
    expect(afterName('Dat is goed. Atrium, lees mijn mail')).toBe('lees mijn mail')
    expect(afterName('Attrium volgende')).toBe('volgende')
    expect(afterName('Atriums zijn mooi')).toBeNull()
  })

  it('ignores what models make of silence, and keeps short answers', () => {
    for (const text of ['Ondertiteld door Amara.org', 'Thanks for watching!', '...', '[Muziek]'])
      expect(isNoise(text), text).toBe(true)
    for (const text of [
      'ja',
      'Bedankt',
      'Nee, morgen',
      'zet de muziek aan',
      'stuur dit naar T3 Code',
    ])
      expect(isNoise(text), text).toBe(false)
  })

  it('stays fast on a long text that repeats itself', () => {
    const from = performance.now()
    isNoise('amara.org'.repeat(400) + '\nx')
    isNoise('muziek '.repeat(4000) + 'x')
    expect(performance.now() - from).toBeLessThan(500)
  })
})

describe('speaking', () => {
  it('cuts a long text between sentences and loses nothing', () => {
    const text = 'Eerste zin. Tweede zin! Derde zin? Vierde zin zonder punt'
    expect(parts(text, 26).join('')).toBe(text)
    expect(parts(text, 26).length).toBeGreaterThan(1)
  })

  it('takes a natural voice before the default one', () => {
    const voice = (name: string, isDefault = false) =>
      ({ name, default: isDefault }) as SpeechSynthesisVoice
    expect(bestVoice([voice('Frank', true), voice('Colette Natural')])?.name).toBe(
      'Colette Natural',
    )
  })
})
