import { readlinkSync, unlinkSync } from 'node:fs'
import { hostname } from 'node:os'
import { basename, join } from 'node:path'

const nameOf = (exe: string): string => basename(exe).replace(/ \(deleted\)$/, '')

function linkOf(path: string): string | null {
  try {
    return readlinkSync(path)
  } catch {
    return null
  }
}

/**
 * Removes the single-instance lock (`SingletonLock`, a link to `<host>-<pid>`) when its number now
 * belongs to another program. A computer that shuts down leaves the lock behind, and after the
 * restart the number can be that of a Chrome process. Electron takes every program called "chrome"
 * for a running Atrium: it waits 20 seconds for an answer and then kills it. A lock without a
 * process is left to Electron, which clears that at once. Linux only.
 */
export function clearStaleLock(userData: string, ownExe: string, proc = '/proc'): boolean {
  const lock = join(userData, 'SingletonLock')
  const [, host, pid] = /^(.+)-(\d+)$/.exec(linkOf(lock) ?? '') ?? []
  if (!pid || host !== hostname()) return false
  const exe = linkOf(join(proc, pid, 'exe'))
  if (!exe || nameOf(exe) === nameOf(ownExe)) return false
  try {
    unlinkSync(lock)
    return true
  } catch {
    return false
  }
}
