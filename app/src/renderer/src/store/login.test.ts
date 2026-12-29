import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { LoginStep } from '@/api/types'
import { createLoginActions } from './login'
import type { Get, Set } from './slice'
import type { AppState } from './types'

const qr = (data = 'one'): LoginStep => ({
  login_id: 'l1',
  step_id: 's1',
  type: 'display_and_wait',
  instructions: 'Scan it',
  display: { type: 'qr', data },
})

let state: AppState
let actions: ReturnType<typeof createLoginActions>
const waitLogin = vi.fn<AtriumClient['waitLogin']>()
const submitLogin = vi.fn<AtriumClient['submitLogin']>()
const cancelLogin = vi.fn<AtriumClient['cancelLogin']>()

beforeEach(() => {
  vi.useFakeTimers()
  waitLogin.mockReset()
  submitLogin.mockReset()
  cancelLogin.mockReset().mockResolvedValue(undefined)
  state = {
    login: { step: qr(), network: 'whatsapp', busy: false, error: null },
  } as unknown as AppState
  setClient({ waitLogin, submitLogin, cancelLogin } as unknown as AtriumClient)
  const set: Set = (partial) => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get: Get = () => state
  actions = createLoginActions(set, get)
  Object.assign(state, actions)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('followLogin', () => {
  it('ends the step when nothing answers any more, so there is a way to start again', async () => {
    waitLogin.mockRejectedValue(new Error('Cannot reach the core'))
    const following = actions.followLogin(new AbortController().signal)
    await vi.runAllTimersAsync()
    await following
    expect(waitLogin).toHaveBeenCalledTimes(5)
    expect(state.login.step?.error).toBe('Cannot reach the core')
  })

  it('takes an error away once the same code is followed again', async () => {
    const controller = new AbortController()
    waitLogin.mockRejectedValueOnce(new Error('Cannot reach the core'))
    waitLogin.mockResolvedValueOnce(qr())
    waitLogin.mockImplementationOnce(() => {
      controller.abort()
      return Promise.reject(new Error('stopped'))
    })
    const following = actions.followLogin(controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(state.login.error).toBe('Cannot reach the core')
    await vi.runAllTimersAsync()
    await following
    expect(state.login.error).toBeNull()
    expect(state.login.step?.error).toBeUndefined()
  })
})

describe('a sign-in whose page closes', () => {
  const site: LoginStep = {
    login_id: 'l1',
    step_id: 's1',
    type: 'cookies',
    instructions: '',
    cookies: { url: 'https://slack.com/signin', fields: [] },
  }
  const complete: LoginStep = {
    login_id: 'l1',
    step_id: 's2',
    type: 'complete',
    instructions: '',
    complete: { account_id: 'a1' },
  }
  const asked = { id: 'r1' }
  const showToast = vi.fn()
  const loadAll = vi.fn(async () => undefined)
  const answerAgent = vi.fn(async () => undefined)
  const endAgentLogin = vi.fn()
  const setView = vi.fn()
  let closeWindow: (result: unknown) => void

  beforeEach(() => {
    for (const fn of [showToast, loadAll, answerAgent, endAgentLogin, setView]) fn.mockClear()
    Object.assign(state, {
      networks: {},
      agentLogin: null,
      login: { step: site, network: 'slack', busy: false, error: null },
      showToast,
      loadAll,
      answerAgent,
      endAgentLogin,
      setView,
    })
    const openLoginWindow = (): Promise<unknown> =>
      new Promise((resolve) => {
        closeWindow = resolve
      })
    vi.stubGlobal('window', { atrium: { openLoginWindow } })
  })

  it('goes on while the window of the network is open, and tells when it is connected', async () => {
    Object.assign(state, { agentLogin: asked })
    submitLogin.mockResolvedValue(complete)
    const signingIn = actions.signInOnSite()
    await actions.leaveLogin()
    closeWindow({ ok: true, values: { d: 'x' } })
    await signingIn
    expect(cancelLogin).not.toHaveBeenCalled()
    expect(submitLogin).toHaveBeenCalledWith('l1', { step_id: 's1', cookies: { d: 'x' } })
    expect(showToast).toHaveBeenCalledWith('Slack is connected', { tone: 'done' })
    expect(answerAgent).toHaveBeenCalledWith(asked, 'done', 'a1')
    expect(loadAll).toHaveBeenCalled()
    expect(state.login.network).toBeNull()
  })

  it('goes on while it is connecting, and tells what went wrong', async () => {
    let refuse: (error: Error) => void = () => undefined
    submitLogin.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    const sending = actions.submitLogin({ cookies: {} })
    await actions.leaveLogin()
    expect(cancelLogin).not.toHaveBeenCalled()
    refuse(new Error('invalid_auth'))
    await sending
    expect(showToast).toHaveBeenCalledWith(
      'Could not connect Slack. invalid_auth',
      expect.objectContaining({ tone: 'error' }),
    )
    expect(cancelLogin).toHaveBeenCalledWith('l1')
    expect(state.login.network).toBeNull()
  })

  it('shows the end on the page when the person came back', async () => {
    submitLogin.mockResolvedValue(complete)
    const signingIn = actions.signInOnSite()
    await actions.leaveLogin()
    actions.returnToLogin()
    closeWindow({ ok: true, values: {} })
    await signingIn
    expect(showToast).not.toHaveBeenCalled()
    expect(state.login.step).toEqual(complete)
  })

  it('stops when the window is closed as well', async () => {
    const signingIn = actions.signInOnSite()
    await actions.leaveLogin()
    closeWindow({ ok: false, cancelled: true })
    await signingIn
    expect(cancelLogin).toHaveBeenCalledWith('l1')
    expect(showToast).not.toHaveBeenCalled()
  })

  it('stops one that still needs the page', async () => {
    await actions.leaveLogin()
    expect(cancelLogin).toHaveBeenCalledWith('l1')
    expect(state.login.network).toBeNull()
  })

  it('does nothing with what comes back after a cancel', async () => {
    const signingIn = actions.signInOnSite()
    await actions.cancelLogin()
    closeWindow({ ok: true, values: {} })
    await signingIn
    expect(submitLogin).not.toHaveBeenCalled()
    expect(state.login.step).toBeNull()
  })
})
