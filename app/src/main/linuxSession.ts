import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import { app } from 'electron'
import { helpersOf, scopeArgs } from './util/helpers'

const run = promisify(execFile)
const RETRY_MS = 2_000

/**
 * When a person logs out or shuts down, systemd stops all processes of Atrium at once. Atrium then
 * crashed before it had closed: Chromium gives up without its helpers, and an AppImage loses its
 * files, also those of the core. With this only Atrium and the core are told to stop, and the
 * helpers leave after them. Without systemd nothing changes.
 */
export async function keepHelpersUntilQuit(): Promise<void> {
  if (process.platform !== 'linux' || !app.isPackaged) return
  const { APPIMAGE } = process.env
  // A helper that leaves between looking and asking makes systemd refuse all of them.
  for (let tries = 3; tries > 0; tries -= 1) {
    try {
      const helpers = helpersOf(process.pid, APPIMAGE ? realpathSync(APPIMAGE) : null)
      await run('busctl', scopeArgs(process.pid, helpers), { timeout: 5_000 })
      return
    } catch (error) {
      if (tries === 1) console.warn('Atrium may not close well at a shutdown:', error)
      else await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }
}

/**
 * Logging out and shutting down come as a signal. Electron quits on it too, but does not tell that
 * from a person who closes Atrium. Only works once the app is ready: Electron sets its own before.
 */
export function onSessionStop(stop: () => void): void {
  if (process.platform !== 'linux') return
  for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.on(signal, stop)
}
