import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '@/api/types'

const storage = (): Storage => {
  const kept = new Map<string, string>()
  return {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  } as Storage
}
const reload = vi.fn()
vi.stubGlobal('localStorage', storage())
vi.stubGlobal('sessionStorage', storage())
vi.stubGlobal('location', { reload })

let state = { loaded: false, copied: null as Set<string> | null, accounts: {}, flushHeld: vi.fn() }
let tell: () => void = () => undefined
vi.mock('@/store', () => ({
  useStore: {
    getState: () => state,
    subscribe: (fn: () => void) => {
      tell = fn
      return () => (tell = () => undefined)
    },
  },
}))
const computers = vi.fn()
vi.mock('./account', () => ({ computers }))

const { arrived, chooseComputer, chosenComputer, leavingComputer, saveSession, switchComputer } =
  await import('./session')
const { followMoved } = await import('./moved')

const account = (id: string, moved: boolean): Account =>
  ({
    id,
    network: 'whatsapp',
    state: moved ? 'logged_out' : 'connected',
    state_message: moved
      ? 'This account works in “Cloud” now. The chats here are from before it moved.'
      : '',
  }) as Account
const show = (...accounts: Account[]): void => {
  state = { ...state, loaded: true, accounts: Object.fromEntries(accounts.map((a) => [a.id, a])) }
}
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  reload.mockClear()
  state = { ...state, loaded: false, copied: null, accounts: {} }
  computers.mockResolvedValue([
    { id: 'cloud', name: 'Cloud', alwaysOn: true },
    { id: 'pc', name: 'Asus', alwaysOn: false },
  ])
  saveSession(
    { token: 't', deviceId: 'd', userId: 'u', name: 'n', dataKey: new Uint8Array(32) },
    true,
  )
  chooseComputer('pc')
})

describe('going to another computer', () => {
  it('knows the way back until the other one is there', () => {
    switchComputer('cloud')
    expect(chosenComputer()).toBe('cloud')
    expect(leavingComputer()).toBe('pc')
    chooseComputer('cloud') // connected, but the app is not there yet
    expect(leavingComputer()).toBe('pc')
    arrived()
    expect(leavingComputer()).toBeNull()
  })
})

describe('a browser that remembers a computer whose accounts moved', () => {
  it('goes along once the accounts are known', async () => {
    followMoved(null)
    show(account('a', true), account('b', true))
    tell()
    await settled()
    expect(chosenComputer()).toBe('cloud')
    expect(reload).toHaveBeenCalledOnce()
  })

  it('waits for the real accounts when it shows a copy', async () => {
    show(account('a', true))
    state.copied = new Set()
    followMoved(null)
    await settled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('stays when an account still works there', async () => {
    show(account('a', true), account('b', false))
    followMoved(null)
    await settled()
    expect(chosenComputer()).toBe('pc')
  })

  it('stays when the other one cannot be reached', async () => {
    computers.mockResolvedValue([{ id: 'pc', name: 'Asus', alwaysOn: false }])
    show(account('a', true))
    followMoved(null)
    await settled()
    expect(chosenComputer()).toBe('pc')
    expect(reload).not.toHaveBeenCalled()
  })

  it('stays when the person chose it after the move, also the next time', async () => {
    show(account('a', true))
    followMoved('pc')
    followMoved(null)
    await settled()
    expect(chosenComputer()).toBe('pc')
    expect(reload).not.toHaveBeenCalled()
  })
})
