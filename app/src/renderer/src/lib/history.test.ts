import { describe, expect, it } from 'vitest'
import type { HistoryImport } from '@/api/types'
import { histories, isImporting, withHistory } from './history'

const one = (network: HistoryImport['network'], more: Partial<HistoryImport> = {}) =>
  ({
    network,
    source: 'network',
    state: 'idle',
    chats: 4,
    done: 1,
    messages: 90,
    waiting: 0,
    ...more,
  }) satisfies HistoryImport

/** What a core from before there was more than WhatsApp says. */
const old = { state: 'running', chats: 9, done: 3, messages: 50, waiting: 7 } as const

describe('the import of every network', () => {
  it('takes the list of the core', () => {
    const networks = [one('whatsapp', { source: 'phone' }), one('discord')]
    expect(histories({ ...networks[0]!, networks })).toBe(networks)
  })

  it('knows that an older core only talks about WhatsApp', () => {
    expect(histories(old)).toEqual([{ ...old, network: 'whatsapp', source: 'phone' }])
    expect(histories({ ...old, chats: 0 })).toEqual([])
    expect(withHistory([], old)).toEqual([{ ...old, network: 'whatsapp', source: 'phone' }])
  })

  it('puts news in its place', () => {
    const list = [one('whatsapp'), one('discord'), one('signal')]
    const news = one('discord', { state: 'running', messages: 91 })
    expect(withHistory(list, news)).toEqual([list[0], news, list[2]])
    expect(withHistory(list, one('slack')).map((h) => h.network)).toEqual([
      'whatsapp',
      'discord',
      'signal',
      'slack',
    ])
    // The last account of a network is gone.
    expect(withHistory(list, one('discord', { chats: 0 }))).toEqual([list[0], list[2]])
  })

  it('goes on while it waits', () => {
    const states = ['idle', 'running', 'phone', 'offline', 'full', 'done'] as const
    expect(states.filter((state) => isImporting(one('discord', { state })))).toEqual([
      'running',
      'phone',
      'offline',
      'full',
    ])
  })
})
