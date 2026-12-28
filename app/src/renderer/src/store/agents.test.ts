import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/client'
import { setClient } from '@/api/session'
import type { AgentRequest } from '@/api/types'
import { createAgentActions } from './agents'
import type { Get, Set } from './slice'
import type { AppState } from './types'

const request: AgentRequest = {
  id: 'r1',
  action: 'add',
  network: 'whatsapp',
  status: 'waiting',
  created_at: 1,
}

let state: AppState
const answerAgent = vi.fn(async (_id: string, body: Partial<AgentRequest>) => ({
  ...request,
  ...body,
}))

beforeEach(() => {
  answerAgent.mockClear()
  setClient({ answerAgent } as unknown as AtriumClient)
  const set: Set = (partial) => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get: Get = () => state
  state = {
    agentRequests: [],
    agentLogin: null,
    setView: vi.fn(),
    ...createAgentActions(set, get),
  } as unknown as AppState
})

describe('agent requests', () => {
  it('opens the sign-in page and says no when it closes without an account', async () => {
    state.agentRequestChanged(request)
    await state.acceptAgentLogin(request)
    expect(state.agentLogin?.id).toBe('r1')
    expect(state.setView).toHaveBeenCalledWith('add-account')
    state.endAgentLogin(request)
    expect(state.agentLogin).toBeNull()
    expect(answerAgent.mock.lastCall).toEqual(['r1', { status: 'declined', account_id: undefined }])
  })

  it('does not say no after the account was added', async () => {
    state.agentRequestChanged(request)
    await state.acceptAgentLogin(request)
    await state.answerAgent(request, 'done', 'acc1')
    expect(state.agentRequests).toEqual([])
    state.endAgentLogin(request)
    expect(answerAgent).toHaveBeenCalledTimes(2)
  })

  it('opens the form for a calendar, filled in with what was asked', async () => {
    const ask: AgentRequest = {
      ...request,
      action: 'calendar_add',
      network: '',
      calendar: { provider: 'infaris' },
    }
    const openDialog = vi.fn()
    state = { ...state, openDialog }
    await state.acceptAgentLogin(ask)
    expect(answerAgent.mock.lastCall?.[1]).toMatchObject({ status: 'accepted' })
    expect(openDialog).toHaveBeenCalledWith({ type: 'calendar-add', ask })
    expect(state.agentLogin).toBeNull()
  })

  it('drops a request that expired', () => {
    state.agentRequestChanged(request)
    state.agentRequestChanged({ ...request, status: 'expired' })
    expect(state.agentRequests).toEqual([])
  })
})
