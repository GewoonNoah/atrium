import { beforeEach, describe, expect, it, vi } from 'vitest'

const cloud = vi.hoisted(() => ({ has: false, aiChat: vi.fn() }))
const prefs = vi.hoisted(() => ({
  aiProvider: 'service',
  aiUrl: 'https://api.openai.com/v1',
  aiModel: 'm',
  aiLocalUrl: 'http://localhost:11434/v1',
  aiLocalModel: 'llama',
  claudeModel: 'sonnet',
  claudeFolder: '',
}))
vi.mock('@/store', () => ({ useStore: { getState: () => ({ prefs }) } }))
vi.mock('@/api/session', () => ({ getClient: () => ({ aiChat: cloud.aiChat }) }))
vi.mock('@/lib/cloudKeys', () => ({
  inCloud: () => Promise.resolve(cloud.has),
  useCloudKeys: Object.assign(() => null, { getState: () => ({ keys: null }) }),
}))

import { askAi } from './ai'
import { ownAddress } from './aiProvider'
import { hasAi } from './helper'

const bridge = {
  aiChat: vi.fn(() => Promise.resolve('local')),
  aiClaude: vi.fn(() => Promise.resolve('claude')),
  claudeState: vi.fn(() => Promise.resolve({ installed: true, signedIn: false, plan: '' })),
  hasSecret: vi.fn(() => Promise.resolve(false)),
}

describe('who gives the AI help', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('window', { atrium: bridge })
    cloud.has = false
    cloud.aiChat.mockResolvedValue({ text: 'cloud' })
    Object.assign(prefs, { aiProvider: 'service', aiLocalModel: 'llama', claudeFolder: '' })
  })

  it('keeps a question for a model on this computer away from the cloud and the key', async () => {
    cloud.has = true
    prefs.aiProvider = 'local'
    expect(await askAi('Do', 'text')).toBe('local')
    expect(cloud.aiChat).not.toHaveBeenCalled()
    expect(bridge.aiChat).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: prefs.aiLocalUrl, model: 'llama', own: true }),
    )
    expect(ownAddress()).toBe(prefs.aiLocalUrl)
  })

  it('asks Claude Code with the chosen model, and with the fastest while somebody writes', async () => {
    prefs.aiProvider = 'claude'
    await askAi('Do', 'text')
    await askAi('Do', 'text', true)
    expect(
      bridge.aiClaude.mock.calls.map(([p]: unknown[]) => (p as { model: string }).model),
    ).toEqual(['sonnet', 'haiku'])
    expect(ownAddress()).toBe('https://api.anthropic.com')
  })

  it('uses the sign-in that was chosen, also when that changes while it looks', async () => {
    Object.assign(prefs, { aiProvider: 'claude', claudeFolder: '.claude-work' })
    await askAi('Do', 'text')
    expect(bridge.aiClaude).toHaveBeenLastCalledWith(
      expect.objectContaining({ folder: '.claude-work' }),
    )
    bridge.claudeState.mockImplementationOnce(() => {
      prefs.claudeFolder = '.claude'
      return Promise.resolve({ installed: true, signedIn: true, plan: '' })
    })
    expect(await hasAi()).toBe(false)
    expect(bridge.claudeState).toHaveBeenLastCalledWith(false, '.claude')
  })

  it('uses the service for anything else, also for a value it does not know', async () => {
    for (const other of ['service', 'other']) {
      prefs.aiProvider = other
      await askAi('Do', 'text')
      expect(bridge.aiChat).toHaveBeenLastCalledWith(
        expect.objectContaining({ baseUrl: prefs.aiUrl, model: 'm' }),
      )
      expect(ownAddress()).toBeNull()
    }
    cloud.has = true
    expect(await askAi('Do', 'text')).toBe('cloud')
  })

  it('is ready when what was chosen is', async () => {
    expect(await hasAi()).toBe(false)
    prefs.aiProvider = 'local'
    expect(await hasAi()).toBe(true)
    prefs.aiLocalModel = ''
    expect(await hasAi()).toBe(false)
    prefs.aiProvider = 'claude'
    expect(await hasAi()).toBe(false)
    bridge.claudeState.mockResolvedValueOnce({ installed: true, signedIn: true, plan: 'pro' })
    expect(await hasAi()).toBe(true)
  })
})
