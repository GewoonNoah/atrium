import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { helpersOf, scopeArgs } from './helpers'

const IMAGE = '/home/a/Atrium.AppImage'

// Making links needs extra rights on Windows, and this is for Linux only.
describe.skipIf(process.platform === 'win32')('helpersOf', () => {
  let proc: string
  beforeEach(() => {
    proc = mkdtempSync(join(tmpdir(), 'atrium-proc-'))
    const add = (pid: number, name: string, parent: number, exe?: string): void => {
      mkdirSync(join(proc, String(pid)))
      writeFileSync(join(proc, String(pid), 'stat'), `${pid} (${name}) S ${parent} 1 1 0\n`)
      if (exe) symlinkSync(exe, join(proc, String(pid), 'exe'))
    }
    add(1, 'systemd', 0)
    add(10, 'atrium-app', 1) // Atrium itself
    add(11, 'atrium-app', 10)
    add(12, 'atrium-app', 11)
    add(13, 'atriumd', 10)
    add(14, 'odd) S 10 (name', 13)
    add(20, 'atrium-app', 1) // another Atrium, with its own data
    add(21, 'atrium-app', 20)
    add(30, 'Atrium.AppImage', 1, IMAGE)
    add(31, 'Other.AppImage', 1, '/home/a/Other.AppImage')
    mkdirSync(join(proc, '40')) // has just left
    mkdirSync(join(proc, 'self'))
  })
  afterEach(() => rmSync(proc, { recursive: true, force: true }))

  it('finds the processes of Chromium, not the core or another Atrium', () => {
    expect(helpersOf(10, null, proc).sort()).toEqual([11, 12])
  })
  it('adds what serves the files of the AppImage', () => {
    expect(helpersOf(10, IMAGE, proc).sort()).toEqual([11, 12, 30])
  })
})

describe('scopeArgs', () => {
  it('names every process, and says how many there are', () => {
    const args = scopeArgs(10, [11, 12])
    expect(args).toContain('atrium-helpers-10.scope')
    const at = args.indexOf('PIDs')
    expect(args.slice(at, at + 5)).toEqual(['PIDs', 'au', '2', '11', '12'])
    const names = ['Description', 'PIDs', 'KillSignal', 'TimeoutStopUSec', 'CollectMode']
    expect(args[args.indexOf('fail') + 1]).toBe(String(names.length))
    for (const name of names) expect(args).toContain(name)
  })
})
