import type { FoundPlace } from '@shared/ipc'

const WAIT_MS = 20_000
/** PERMISSION_DENIED of the browser. */
const DENIED = 1

const NOT_FOUND = 'Could not find your location. Search for an address instead.'

const askSystem = (): Promise<FoundPlace> =>
  new Promise((resolve, reject) => {
    if (!globalThis.navigator?.geolocation) return reject(new Error(NOT_FOUND))
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({ lat: coords.latitude, lng: coords.longitude, accuracy: coords.accuracy }),
      (problem) =>
        reject(
          new Error(
            problem.code === DENIED
              ? 'Atrium may not see your location. Allow it in the settings of your browser or computer, or search for an address.'
              : NOT_FOUND,
          ),
        ),
      { timeout: WAIT_MS, enableHighAccuracy: true },
    )
  })

/**
 * Where the person is, after they allow it: the browser asks that itself, the desktop app with a
 * question of its own. Null when they say no there. Rejects with a text to show.
 */
export async function whereAmI(): Promise<FoundPlace | null> {
  const bridge = globalThis.window?.atrium
  if (!bridge) return askSystem()
  const found = await bridge.whereAmI?.().catch(() => undefined)
  if (found === 'no') return null
  if (found === 'ask-system') return askSystem()
  if (found === 'no-wifi')
    throw new Error(
      'Atrium sees too few Wi-Fi networks to find where you are. Turn on Wi-Fi, or search for an address.',
    )
  if (!found || found === 'unknown') throw new Error(NOT_FOUND)
  return found
}
