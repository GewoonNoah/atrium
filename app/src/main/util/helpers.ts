import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'

/** How long the helpers may stay after a stop. Atrium itself is gone within seconds. */
const STOP_USEC = 20_000_000

function statOf(proc: string, pid: number): { name: string; parent: number } | null {
  try {
    // "<pid> (<name>) <state> <parent> ..."; a name can hold spaces and brackets itself.
    const [, name = '', parent] =
      /^\d+ \((.*)\) \S (\d+) /s.exec(readFileSync(join(proc, String(pid), 'stat'), 'utf8')) ?? []
    return parent ? { name, parent: Number(parent) } : null
  } catch {
    return null // It has left.
  }
}

function runs(proc: string, pid: number, file: string): boolean {
  try {
    return readlinkSync(join(proc, String(pid), 'exe')) === file
  } catch {
    return false // It has left, or belongs to somebody else.
  }
}

/**
 * The processes Atrium cannot do without while it closes: those of Chromium (its children with the
 * same name, so not the core), and with an AppImage the one that serves its files.
 */
export function helpersOf(main: number, image: string | null, proc = '/proc'): number[] {
  const stats = new Map(
    readdirSync(proc)
      .filter((name) => /^\d+$/.test(name))
      .map((name) => [Number(name), statOf(proc, Number(name))] as const),
  )
  const own = stats.get(main)?.name
  const isOurs = (pid: number): boolean => {
    const stat = stats.get(pid)
    if (!stat || stat.name !== own) return false
    return stat.parent === main || isOurs(stat.parent)
  }
  return [...stats.keys()].filter(
    (pid) => pid !== main && (isOurs(pid) || (!!image && runs(proc, pid, image))),
  )
}

/**
 * The arguments for busctl that put processes in a systemd scope which does not stop them, but
 * waits until they leave. They do that by themselves when Atrium is gone.
 */
export function scopeArgs(main: number, pids: readonly number[]): string[] {
  const manager = 'org.freedesktop.systemd1'
  return [
    ...['--user', '--quiet', 'call', manager, '/org/freedesktop/systemd1', `${manager}.Manager`],
    ...['StartTransientUnit', 'ssa(sv)a(sa(sv))', `atrium-helpers-${main}.scope`, 'fail', '5'],
    ...['Description', 's', 'Helpers of Atrium'],
    ...['PIDs', 'au', String(pids.length), ...pids.map(String)],
    ...['KillSignal', 'i', String(constants.signals.SIGCONT)],
    ...['TimeoutStopUSec', 't', String(STOP_USEC)],
    ...['CollectMode', 's', 'inactive-or-failed'],
    '0',
  ]
}
