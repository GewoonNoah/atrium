import { describe, expect, it, vi } from 'vitest'
import { FileKey, type FileKeyDeps } from './fileKey'

function setup(over: Partial<FileKeyDeps> = {}) {
  const disk: { sealed: string | null } = { sealed: null }
  let made = 0
  const deps: FileKeyDeps = {
    read: async () => disk.sealed,
    write: async (sealed) => {
      disk.sealed = sealed
    },
    canEncrypt: async () => true,
    encrypt: async (text) => `sealed:${text}`,
    decrypt: async (sealed) => (sealed.startsWith('sealed:') ? sealed.slice(7) : null),
    random: () => `key${++made}`,
    onLate: vi.fn(),
    waitMs: 1000,
    ...over,
  }
  return { disk, deps, key: new FileKey(deps) }
}

describe('FileKey', () => {
  it('makes a key once and finds it again', async () => {
    const { disk, deps, key } = setup()
    expect(await key.get()).toBe('key1')
    expect(disk.sealed).toBe('sealed:key1')
    expect(await key.get()).toBe('key1')
    expect(await new FileKey(deps).get()).toBe('key1')
  })

  it('makes none without a keyring, and finds it once there is one', async () => {
    let open = false
    const { disk, key } = setup({ canEncrypt: async () => open })
    expect(await key.get()).toBeNull()
    expect(disk.sealed).toBeNull()
    open = true
    expect(await key.get()).toBe('key1')
  })

  it('never replaces a key that it cannot open or read', async () => {
    const { disk, key } = setup()
    disk.sealed = 'of another keyring'
    expect(await key.get()).toBeNull()
    expect(disk.sealed).toBe('of another keyring')

    const write = vi.fn()
    const broken = setup({ read: () => Promise.reject(new Error('EACCES')), write })
    expect(await broken.key.get()).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  it('uses no key that was not kept or does not come back', async () => {
    expect(await setup({ write: () => Promise.reject(new Error('ENOSPC')) }).key.get()).toBeNull()
    const write = vi.fn()
    expect(await setup({ decrypt: async () => null, write }).key.get()).toBeNull()
    expect(write).not.toHaveBeenCalled()
  })

  it('does not wait for a keyring that asks for its password, and tells when it opened', async () => {
    let unlock = (): void => undefined
    const opened = new Promise<boolean>((resolve) => (unlock = () => resolve(true)))
    const canEncrypt = vi.fn(() => opened)
    const { disk, deps, key } = setup({ canEncrypt, waitMs: 5 })
    disk.sealed = 'sealed:old'
    expect(await key.get()).toBeNull()
    expect(await key.get()).toBeNull()
    expect(canEncrypt).toHaveBeenCalledTimes(1)
    expect(deps.onLate).not.toHaveBeenCalled()
    unlock()
    await vi.waitFor(() => expect(deps.onLate).toHaveBeenCalledTimes(1))
    expect(await key.get()).toBe('old')
  })

  it('does not start the core again for a key that is new', async () => {
    let unlock = (): void => undefined
    const opened = new Promise<boolean>((resolve) => (unlock = () => resolve(true)))
    const { disk, deps, key } = setup({ canEncrypt: () => opened, waitMs: 5 })
    expect(await key.get()).toBeNull()
    unlock()
    await vi.waitFor(() => expect(disk.sealed).toBe('sealed:key1'))
    expect(await key.get()).toBe('key1')
    expect(deps.onLate).not.toHaveBeenCalled()
  })
})
