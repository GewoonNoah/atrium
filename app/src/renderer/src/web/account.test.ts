import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { SignIn, twoStep } from './account'
import type { WebSession } from './session'

const session: WebSession = {
  token: 't',
  deviceId: 'd',
  userId: 'u-1',
  name: 'devon',
  dataKey: new Uint8Array(32),
}
const kdf = { alg: 'argon2id', t: 3, m: 65536, p: 1 }

let sent: { code?: string }[]
let answer: { status: number; body: unknown }

beforeEach(() => {
  sent = []
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url === '/v1/login') sent.push(JSON.parse(init.body as string) as { code?: string })
    if (url === '/v1/login' || url === '/v1/two-step')
      return Promise.resolve(Response.json(answer.body, { status: answer.status }))
    return Promise.resolve(Response.json({ salt: 'AAAAAAAAAAAAAAAAAAAAAA==', kdf }))
  })
})
afterEach(() => vi.unstubAllGlobals())

const refusal = async (p: Promise<unknown>): Promise<string | undefined> => {
  const e: unknown = await p.catch((err: unknown) => err)
  return e instanceof ApiError ? e.code : String(e)
}

it('says that an account asks for a code, and sends the one that was typed', async () => {
  const signIn = new SignIn(() => undefined)
  answer = { status: 403, body: { code: 'second_step', message: '' } }
  expect(await refusal(signIn.withPassword('devon', 'a long password'))).toBe('sync_second_step')
  expect(sent[0]?.code).toBeUndefined()
  answer = { status: 403, body: { code: 'wrong_step_code', message: '' } }
  expect(await refusal(signIn.withPassword('devon', 'a long password', '123456'))).toBe(
    'sync_wrong_step_code',
  )
  expect(sent[1]?.code).toBe('123456')
})

it('shows whether two-step verification is on', async () => {
  answer = { status: 200, body: { on: true, backup_left: 9 } }
  expect(await twoStep(session)).toEqual({ available: true, on: true, backup_left: 9 })
})
