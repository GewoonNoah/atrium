import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearStaleLock } from './staleLock'

const OWN = '/tmp/.mount_AtriumNew/atrium-app'

// Making links needs extra rights on Windows, and the lock is only a link on Linux and macOS.
describe.skipIf(process.platform === 'win32')('clearStaleLock', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'atrium-lock-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const lockedBy = (exe: string | null, host = hostname()): void => {
    symlinkSync(`${host}-9141`, join(dir, 'SingletonLock'))
    mkdirSync(join(dir, 'proc/9141'), { recursive: true })
    if (exe) symlinkSync(exe, join(dir, 'proc/9141/exe'))
  }
  const clear = (): boolean => clearStaleLock(dir, OWN, join(dir, 'proc'))
  const locked = (): boolean =>
    !!lstatSync(join(dir, 'SingletonLock'), { throwIfNoEntry: false })?.isSymbolicLink()

  it('removes a lock whose number now belongs to another program', () => {
    lockedBy('/opt/google/chrome/chrome')
    expect(clear()).toBe(true)
    expect(locked()).toBe(false)
  })
  it('keeps the lock of an Atrium that runs, also from another mount or after an update', () => {
    lockedBy('/tmp/.mount_AtriumOld/atrium-app (deleted)')
    expect(clear()).toBe(false)
    expect(locked()).toBe(true)
  })
  it('leaves a lock without a process, or of another computer, to Electron', () => {
    lockedBy(null)
    expect(clear()).toBe(false)
    rmSync(join(dir, 'SingletonLock'))
    rmSync(join(dir, 'proc'), { recursive: true })
    lockedBy('/opt/google/chrome/chrome', 'another-computer')
    expect(clear()).toBe(false)
    expect(locked()).toBe(true)
  })
  it('does nothing without a lock', () => {
    expect(clear()).toBe(false)
  })
})
