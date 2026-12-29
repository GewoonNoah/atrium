import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chooseMic, chosenMic, microphones, openMic } from './micChoice'

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  })
})
afterEach(() => vi.unstubAllGlobals())

const opens = (answer: (audio: MediaTrackConstraints) => unknown): MediaTrackConstraints[] => {
  const asked: MediaTrackConstraints[] = []
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async ({ audio }: { audio: MediaTrackConstraints }) => {
        asked.push(audio)
        return answer(audio)
      },
    },
  })
  return asked
}
const chosen = { channelCount: 1, deviceId: { exact: 'usb' } }

it('opens the microphone of the system until another one is chosen', async () => {
  const asked = opens(() => 'sound')
  await openMic({ channelCount: 1 })
  chooseMic('usb')
  await openMic({ channelCount: 1 })
  chooseMic('')
  expect(chosenMic()).toBe('')
  await openMic({ channelCount: 1 })
  expect(asked).toEqual([{ channelCount: 1 }, chosen, { channelCount: 1 }])
})

it('uses the one of the system while the chosen one is not connected', async () => {
  chooseMic('usb')
  const asked = opens((audio) => {
    if (audio.deviceId) throw new DOMException('', 'OverconstrainedError')
    return 'sound'
  })
  expect(await openMic({ channelCount: 1 })).toBe('sound')
  expect(asked).toEqual([chosen, { channelCount: 1 }])
  // It is used again once it is back.
  expect(chosenMic()).toBe('usb')
})

it('does not ask twice when the microphone is not allowed', async () => {
  chooseMic('usb')
  const asked = opens(() => {
    throw new DOMException('', 'NotAllowedError')
  })
  await expect(openMic({})).rejects.toThrow()
  expect(asked).toHaveLength(1)
})

it('lists every microphone once, and none that the browser does not name yet', async () => {
  const device = (kind: string, deviceId: string, label: string): object => ({
    kind,
    deviceId,
    label,
  })
  vi.stubGlobal('navigator', {
    mediaDevices: {
      enumerateDevices: async () => [
        device('audioinput', 'default', 'Default'),
        device('audioinput', 'communications', 'Communications'),
        device('audioinput', 'a', 'Built-in'),
        device('audioinput', '', ''),
        device('audiooutput', 'b', 'Speakers'),
      ],
    },
  })
  expect(await microphones()).toEqual([{ id: 'a', name: 'Built-in' }])
})

it('has none on a page that may not use one', async () => {
  vi.stubGlobal('navigator', {})
  expect(await microphones()).toEqual([])
})
