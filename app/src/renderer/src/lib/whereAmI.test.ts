import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WhereAmI } from '@shared/ipc'
import { whereAmI } from './whereAmI'

const HERE = { lat: 52.1, lng: 5.2, accuracy: 30 }

type Ask = (ok: (p: unknown) => void, no: (e: { code: number }) => void) => void
const system = (getCurrentPosition: Ask): void => {
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })
}
const desktop = (answer?: WhereAmI): void => {
  vi.stubGlobal('window', { atrium: answer ? { whereAmI: async () => answer } : {} })
}
const works: Ask = (ok) => ok({ coords: { latitude: 52.1, longitude: 5.2, accuracy: 30 } })

afterEach(() => vi.unstubAllGlobals())

describe('whereAmI', () => {
  it('asks the browser in the browser', async () => {
    system(works)
    expect(await whereAmI()).toEqual(HERE)
    system((_ok, no) => no({ code: 1 }))
    await expect(whereAmI()).rejects.toThrow('may not see your location')
    system((_ok, no) => no({ code: 3 }))
    await expect(whereAmI()).rejects.toThrow('Could not find your location')
  })

  it('goes by the answer of the person and the computer in the app', async () => {
    const ask = vi.fn(works)
    system(ask)
    desktop('no')
    expect(await whereAmI()).toBeNull()
    desktop(HERE)
    expect(await whereAmI()).toEqual(HERE)
    desktop('no-wifi')
    await expect(whereAmI()).rejects.toThrow('Wi-Fi')
    desktop('unknown')
    await expect(whereAmI()).rejects.toThrow('Could not find your location')
    desktop()
    await expect(whereAmI()).rejects.toThrow('Could not find your location')
    expect(ask).not.toHaveBeenCalled()
    desktop('ask-system')
    expect(await whereAmI()).toEqual(HERE)
  })
})
