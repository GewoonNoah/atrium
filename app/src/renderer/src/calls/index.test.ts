import { beforeEach, expect, it, vi } from 'vitest'
import type { AtriumClient } from '@/api/http'
import { setClient } from '@/api/session'
import type { Call } from '@/api/types'
import { chat } from '@/testing/fixtures'

const session = vi.hoisted(() => ({ close: vi.fn(), setMuted: vi.fn(), setCamera: vi.fn() }))
vi.mock('./session', () => ({
  Session: vi.fn(function () {
    return session
  }),
  canEncode: () => Promise.resolve(true),
}))

// The store reads these while it is created, and these tests run without a browser.
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('window', globalThis)
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('document', { hasFocus: () => true })
const { useStore } = await import('@/store')
const { CLIENT, useCalls } = await import('.')

const base: Call = {
  id: 'k1',
  account_id: 'a1',
  network: 'whatsapp',
  chat_id: 'c1',
  name: 'Sanne',
  video: false,
  outgoing: false,
  state: 'ringing',
  media: 'frames',
  created_at: 1,
  peer_muted: false,
  peer_video: false,
}
const track = { stop: vi.fn() }
const api = {
  calls: vi.fn(() => Promise.resolve([] as Call[])),
  startCall: vi.fn(() => Promise.resolve({ ...base, outgoing: true, client: CLIENT })),
  answerCall: vi.fn(() => Promise.resolve({ ...base, client: CLIENT, state: 'connecting' })),
  hangUpCall: vi.fn(() => Promise.resolve()),
  setCall: vi.fn(() => Promise.resolve()),
}
const media = vi.fn(() => Promise.resolve({ getTracks: () => [track] }))
const s = () => useCalls.getState()

beforeEach(() => {
  vi.clearAllMocks()
  media.mockImplementation(() => Promise.resolve({ getTracks: () => [track] }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: media } })
  setClient(api as unknown as AtriumClient)
  useStore.setState({ chats: { c1: chat('c1', { network: 'whatsapp' }) }, toast: null })
  useCalls.setState({ calls: {}, mine: null, starting: null, over: null })
})

it('calls, mutes and hangs up', async () => {
  await s().start('c1', false)
  expect(s().mine?.id).toBe('k1')
  s().setMuted(true)
  expect(session.setMuted).toHaveBeenCalledWith(true)
  s().hangUp()
  expect(api.hangUpCall).toHaveBeenCalledWith('k1', CLIENT)
  expect(session.close).toHaveBeenCalled()
  expect(s()).toMatchObject({ mine: null, calls: {}, over: { reason: 'hangup' } })
})

it('does not call without a microphone', async () => {
  media.mockRejectedValueOnce(new DOMException('', 'NotFoundError'))
  await s().start('c1', false)
  expect(api.startCall).not.toHaveBeenCalled()
  expect(s().starting).toBeNull()
  expect(useStore.getState().toast?.text).toContain('No microphone')
})

it('hangs up a call that was given up while it was being placed', async () => {
  api.startCall.mockImplementationOnce(() => {
    s().hangUp()
    return Promise.resolve({ ...base, id: 'k2', outgoing: true, client: CLIENT })
  })
  await s().start('c1', false)
  expect(api.hangUpCall).toHaveBeenCalledWith('k2', CLIENT)
  expect(track.stop).toHaveBeenCalled()
  expect(s().mine).toBeNull()
})

it('goes on without a camera, and says so to the other side', async () => {
  const call = { ...base, id: 'k3', video: true }
  s().changed(call)
  api.answerCall.mockResolvedValueOnce({ ...call, client: CLIENT, state: 'connecting' })
  media
    .mockResolvedValueOnce({ getTracks: () => [track] })
    .mockRejectedValueOnce(new DOMException('', 'NotFoundError'))
  await s().answer('k3', true)
  expect(s().mine).toMatchObject({ id: 'k3', camera: null })
  expect(api.setCall).toHaveBeenCalledWith('k3', CLIENT, { camera: false })
})

it('stops ringing when the call is answered somewhere else', () => {
  s().changed({ ...base, id: 'k4' })
  expect(s().calls.k4).toBeDefined()
  s().changed({ ...base, id: 'k4', state: 'ended', reason: 'elsewhere' })
  s().changed({ ...base, id: 'k4' }) // a late one from before
  expect(s()).toMatchObject({ calls: {}, over: null })
})

it('ends its call when the core does not know it any more', async () => {
  api.startCall.mockResolvedValueOnce({ ...base, id: 'k5', outgoing: true, client: CLIENT })
  await s().start('c1', false)
  await s().load()
  expect(s()).toMatchObject({ mine: null, over: { id: 'k5', reason: 'lost' } })
})
