import { isWebVersion } from '@/lib/web'
import { isAppleTouch, isInstalled } from '@/web/installed'

/**
 * Who may use the microphone and camera is up to the browser, and some ask again for every call: the
 * page cannot change that, but the person can, once. This finds out that it asks again. The desktop
 * app never asks by itself.
 */
type Device = 'microphone' | 'camera'

const KEY = 'atrium.call-devices'
/** In the list once the person was told how to stop the question. */
const TOLD = 'told'

function known(): string[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Whether the browser is going to ask. False when it does not tell. */
async function asks(device: Device): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: device })).state === 'prompt'
  } catch {
    return false
  }
}

/**
 * Call it right before the devices open. What it gives is for right after they did: true, once in
 * this browser, when it asked for something that the person allowed in an earlier call.
 */
export function watchQuestion(video: boolean): () => Promise<boolean> {
  // An app on the home screen of an iPhone has no such setting.
  if (!isWebVersion || (isAppleTouch() && isInstalled())) return () => Promise.resolve(false)
  const devices: Device[] = video ? ['microphone', 'camera'] : ['microphone']
  const before = Promise.all(devices.map(asks))
  return async () => {
    const asked = await before
    const list = known()
    const again = !list.includes(TOLD) && devices.some((d, i) => asked[i] && list.includes(d))
    try {
      const next = new Set([...list, ...devices, ...(again ? [TOLD] : [])])
      localStorage.setItem(KEY, JSON.stringify([...next]))
    } catch {
      return false // It cannot be remembered, so it would be said in every call.
    }
    return again
  }
}
