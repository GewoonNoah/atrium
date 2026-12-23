import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { coreOverrides, type CoreOverrides } from './util/devFlags'
import { mediaTokenFor } from './util/mediaToken'
import type { CoreConnection, CoreStatus } from '../shared/ipc'

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 15000]
const MAX_FAILURES = 6
const STABLE_AFTER_MS = 30_000
/**
 * A crash is noticed at once; this only catches a core that hangs. Generous, because a slow
 * disk, a virus scan or a database upgrade can take a while and must not be cut off halfway.
 */
const READY_TIMEOUT_MS = 180_000
const STOP_GRACE_MS = 5000

interface ReadyLine {
  event: 'ready'
  version: string
  port: number
  token: string
}

function isReadyLine(value: unknown): value is ReadyLine {
  const v = value as Partial<ReadyLine> | null
  return !!v && v.event === 'ready' && typeof v.port === 'number' && typeof v.token === 'string'
}

/** Where the core binary lives: ATRIUM_CORE (a packaged app needs --atrium-dev for it), the dev build next to the app, or app resources. */
function overrides(): CoreOverrides {
  return coreOverrides(app.isPackaged, process.argv, process.env)
}

export function resolveCoreBinary(): string {
  const exe = process.platform === 'win32' ? 'atriumd.exe' : 'atriumd'
  const { binary } = overrides()
  if (binary) return binary
  if (app.isPackaged) return join(process.resourcesPath, 'core', exe)
  return join(app.getAppPath(), '..', 'core', 'bin', exe)
}

type Listener = (status: CoreStatus) => void

/** Supervises the `atriumd` sidecar: spawn, handshake, restart with backoff, kill on quit. */
export class CoreSupervisor {
  private child: ChildProcess | null = null
  private status: CoreStatus = { state: 'starting' }
  private listeners = new Set<Listener>()
  private failures = 0
  private stopping = false
  private restartTimer: NodeJS.Timeout | null = null
  private leaving: Promise<void> = Promise.resolve()
  private extraEnv: Record<string, string> = {}
  /** Counts starts and stops, so that a start that still waits for the key does not go on. */
  private turn = 0
  private sampling = false
  private waiters: Array<{ resolve: (c: CoreConnection) => void; reject: (e: Error) => void }> = []

  constructor(
    private readonly dataDir: string,
    private readonly devOrigin: string | null = null,
    /** The key that seals the Atrium sign-in on disk, or null when there is none. */
    private readonly key: () => Promise<string | null> = () => Promise.resolve(null),
  ) {}

  onStatus(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getStatus(): CoreStatus {
    return this.status
  }

  /** Resolves with the connection once the core is ready (also after a restart). */
  connection(): Promise<CoreConnection> {
    if (this.status.state === 'ready') return Promise.resolve(this.status.connection)
    if (this.status.state === 'failed') return Promise.reject(new Error(this.status.message))
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }))
  }

  /** Whether the core runs on made-up chats. Not stored: the next start of Atrium is the real one. */
  get sample(): boolean {
    return this.sampling
  }

  async setSample(on: boolean): Promise<void> {
    if (this.sampling === on) return
    this.sampling = on
    await this.restart()
  }

  /** Extra environment for the next start of the core, such as the proxy. */
  setEnv(env: Record<string, string>): void {
    this.extraEnv = env
  }

  start(): void {
    this.stopping = false
    void this.launch()
  }

  private async launch(): Promise<void> {
    const turn = ++this.turn
    const key = await this.key()
    if (!this.stopping && turn === this.turn) this.spawnCore(key)
  }

  /** Manual retry after the supervisor gave up. */
  async restart(): Promise<void> {
    this.failures = 0
    const turn = ++this.turn
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.setStatus({ state: 'starting' })
    // Two cores must never share a data directory, so wait for the old one to leave.
    await this.shutDown()
    if (!this.stopping && turn === this.turn) await this.launch()
  }

  /** Resolves when the core has left, so its files and database are free. */
  stop(): Promise<void> {
    this.stopping = true
    this.turn += 1
    if (this.restartTimer) clearTimeout(this.restartTimer)
    return this.shutDown()
  }

  /** Closing stdin asks the core to exit cleanly (`--with-parent`); killing is the fallback. */
  private shutDown(): Promise<void> {
    const child = this.child
    this.child = null
    // Already on its way out: wait for that one.
    if (!child || child.exitCode !== null || child.signalCode !== null) return this.leaving
    this.leaving = new Promise((resolve) => {
      const timer = setTimeout(() => child.kill(), STOP_GRACE_MS)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.stdin?.end()
    })
    return this.leaving
  }

  private setStatus(status: CoreStatus): void {
    this.status = status
    if (status.state === 'ready') {
      this.waiters.splice(0).forEach((w) => w.resolve(status.connection))
    } else if (status.state === 'failed') {
      this.waiters.splice(0).forEach((w) => w.reject(new Error(status.message)))
    }
    this.listeners.forEach((l) => l(status))
  }

  private spawnCore(key: string | null): void {
    const binary = resolveCoreBinary()
    if (!existsSync(binary)) {
      this.setStatus({
        state: 'failed',
        message: `Core binary not found at ${binary}. Build it or set ATRIUM_CORE.`,
      })
      return
    }
    const args = ['--with-parent', '--data-dir', join(this.dataDir, 'core')]
    if (this.devOrigin) args.push('--allow-origin', this.devOrigin)
    if (key) args.push('--key-stdin')
    // The core then works in a temporary folder and connects to nothing.
    const sample = this.sampling
    if (sample) args.push('--demo')
    args.push(...overrides().args)
    const child = spawn(binary, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...this.extraEnv },
    })
    this.child = child
    // A core that stops at once closes the pipe; its exit is what counts.
    child.stdin?.on('error', () => undefined)
    // Not in the arguments or the environment: other programs can read those.
    if (key) child.stdin?.write(`${key}\n`)
    const startedAt = Date.now()
    let ready = false

    const readyTimer = setTimeout(() => {
      if (!ready) child.kill()
    }, READY_TIMEOUT_MS)

    createInterface({ input: child.stdout! }).on('line', (line) => {
      if (ready) return
      try {
        const parsed: unknown = JSON.parse(line)
        if (!isReadyLine(parsed)) return
        ready = true
        clearTimeout(readyTimer)
        this.setStatus({
          state: 'ready',
          connection: {
            baseUrl: `http://127.0.0.1:${parsed.port}`,
            token: parsed.token,
            mediaToken: mediaTokenFor(parsed.token),
            version: parsed.version,
            ...(sample && { sample }),
          },
        })
      } catch {
        // Not the handshake line; ignore (the core may print logs on stdout).
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[core] ${chunk}`))

    child.once('error', (error) => this.onExit(child, startedAt, ready, error.message))
    child.once('exit', (code, signal) =>
      this.onExit(child, startedAt, ready, `exited with ${signal ?? code}`),
    )
  }

  private onExit(child: ChildProcess, startedAt: number, wasReady: boolean, reason: string): void {
    if (this.child !== child) return
    this.child = null
    if (this.stopping) return
    if (wasReady && Date.now() - startedAt > STABLE_AFTER_MS) this.failures = 0
    this.failures += 1
    if (this.failures > MAX_FAILURES) {
      // "Try again" then starts the real one.
      this.sampling = false
      this.setStatus({ state: 'failed', message: `The core keeps stopping (${reason}).` })
      return
    }
    this.setStatus({ state: 'restarting', attempt: this.failures, reason })
    const delay = BACKOFF_MS[Math.min(this.failures - 1, BACKOFF_MS.length - 1)] ?? 15000
    this.restartTimer = setTimeout(() => void this.launch(), delay)
  }
}
