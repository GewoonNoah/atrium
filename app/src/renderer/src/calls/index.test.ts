import { beforeEach, describe, expect, it, vi } from 'vitest'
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
const both = {
  getTracks: () => [track],
  getAudioTracks: () => [track],
  getVideoTracks: () => [track],
}
vi.stubGlobal(
  'MediaStream',
  class {
    constructor(private tracks: unknown[]) {}
    getTracks = () => this.tracks
  },
)
const api = {
  calls: vi.fn(() => Promise.resolve([] as Call[])),
  startCall: vi.fn(() => Promise.resolve({ ...base, outgoing: true, client: CLIENT })),
  answerCall: vi.fn(() => Promise.resolve({ ...base, client: CLIENT, state: 'connecting' })),
  hangUpCall: vi.fn(() => Promise.resolve()),
  setCall: vi.fn(() => Promise.resolve()),
}
const media = vi.fn((_wanted: MediaStreamConstraints) => Promise.resolve(both))
const s = () => useCalls.getState()

beforeEach(() => {
  vi.clearAllMocks()
  media.mockImplementation(() => Promise.resolve(both))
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
  media.mockRejectedValueOnce(new DOMException('', 'NotFoundError'))
  await s().answer('k3', true)
  expect(s().mine).toMatchObject({ id: 'k3', camera: null })
  expect(api.setCall).toHaveBeenCalledWith('k3', CLIENT, { camera: false })
  expect(media).toHaveBeenCalledTimes(2)
  expect(media.mock.lastCall?.[0]).not.toHaveProperty('video')
  expect(useStore.getState().toast?.text).toBe('No camera found')
})

it('asks for the microphone and the camera in one question', async () => {
  api.startCall.mockResolvedValueOnce({ ...base, id: 'k6', video: true, client: CLIENT })
  await s().start('c1', true)
  expect(media).toHaveBeenCalledOnce()
  expect(media.mock.lastCall?.[0]).toMatchObject({ audio: {}, video: {} })
  expect(s().mine?.camera).toBeTruthy()
})

it('uses the chosen microphone in a video call too', async () => {
  vi.stubGlobal('localStorage', { getItem: () => 'usb', setItem: () => {}, removeItem: () => {} })
  api.startCall.mockResolvedValueOnce({ ...base, id: 'k7', video: true, client: CLIENT })
  await s().start('c1', true)
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  expect(media).toHaveBeenCalledOnce()
  expect(media.mock.lastCall?.[0]).toMatchObject({
    audio: { deviceId: { exact: 'usb' } },
    video: {},
  })
})

it('does not ask again for a call that was given up during the question', async () => {
  media.mockImplementationOnce(() => {
    s().hangUp()
    return Promise.reject(new DOMException('', 'NotAllowedError'))
  })
  await s().start('c1', true)
  expect(media).toHaveBeenCalledOnce()
  expect(api.startCall).not.toHaveBeenCalled()
  expect(useStore.getState().toast).toBeNull()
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

describe('sharing a screen', () => {
  let ended: () => void = () => undefined
  const shown = {
    stop: vi.fn(),
    addEventListener: (_: string, run: () => void) => void (ended = run),
  }
  const screen = { getTracks: () => [shown], getVideoTracks: () => [shown] }
  const display = vi.fn(() => Promise.resolve(screen))

  const inCall = async (video: boolean): Promise<string> => {
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: media, getDisplayMedia: display },
    })
    const id = `share${Math.random()}`
    const call = { ...base, id, video, outgoing: true, client: CLIENT, state: 'active' as const }
    api.startCall.mockResolvedValueOnce(call)
    await s().start('c1', video)
    api.setCall.mockClear()
    return id
  }

  it('takes the place of the camera, which comes back when the system stops it', async () => {
    const id = await inCall(true)
    await s().setScreen(true)
    expect(session.setCamera).toHaveBeenLastCalledWith(screen, true)
    expect(api.setCall).toHaveBeenLastCalledWith(id, CLIENT, { camera: true, screen: true })
    expect(s().mine).toMatchObject({ screen, camera: null })
    ended()
    await vi.waitFor(() => expect(s().mine?.camera).toBeTruthy())
    expect(s().mine).toMatchObject({ screen: null, cameraBusy: false })
    expect(api.setCall).toHaveBeenLastCalledWith(id, CLIENT, { camera: true, screen: false })
  })

  it('leaves the call as it was when nobody picks a screen', async () => {
    await inCall(false)
    display.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
    await s().setScreen(true)
    expect(s().mine).toMatchObject({ screen: null, camera: null, cameraBusy: false })
    expect(api.setCall).not.toHaveBeenCalled()
    expect(useStore.getState().toast).toBeNull()
  })

  it('stops when the other side cannot get it', async () => {
    const id = await inCall(false)
    api.setCall.mockRejectedValueOnce(new Error('no'))
    await s().setScreen(true)
    expect(session.setCamera).toHaveBeenLastCalledWith(null)
    expect(s().mine).toMatchObject({ screen: null, camera: null })
    expect(api.setCall).toHaveBeenLastCalledWith(id, CLIENT, { camera: false, screen: false })
    expect(useStore.getState().toast?.text).toContain('could not be shared')
  })
})
