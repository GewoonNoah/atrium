/** The states of an update, without electron: what to check, when to download, when to install. */
import type { UpdateState } from '../../shared/ipc'
import type { Install } from './installType'
import type { PickedRelease } from './release'

export const FIRST_CHECK_MS = 15_000
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000
/** While a download waits to be installed, so it stays the newest one. */
export const READY_CHECK_MS = 30 * 60 * 1000
/** After an automatic check or download that failed. */
export const RETRY_MS = 10 * 60 * 1000
/** While a download waits: how often to look whether nobody is there. */
export const AWAY_CHECK_MS = 30 * 1000

export interface FlowDeps {
  install: Install
  /** Whether this copy may check by itself; off in development and under test. */
  timed: boolean
  /** The newest release that is newer than this one, or null. Throws when it cannot tell. */
  find(): Promise<PickedRelease | null>
  /** Downloads and checks everything; after this only `apply` is left. */
  download(release: PickedRelease, progress: (percent: number) => void): Promise<void>
  /** Stops the core, installs and quits. Rejects when the app stays on this version. */
  apply(release: PickedRelease, restart: boolean, byItself: boolean): Promise<void>
  /** Whether Atrium may restart into this one now without asking: nobody would notice. */
  mayRestart(release: PickedRelease): boolean
  /** Temporary files of an update that is done with. */
  cleanUp(): Promise<void>
  changed(state: UpdateState): void
}

const CHECK_FAILED = 'Could not check. Look at your internet connection and try again.'
const CHECK_UNCLEAR = 'GitHub is busy right now. Your internet works; try again later.'
const DOWNLOAD_FAILED = 'The download did not work. Try again later.'
const INSTALL_FAILED = 'Could not install the update. Download it from GitHub instead.'

/** GitHub was reached but did not give a usable answer. */
export class UnclearAnswer extends Error {}

export class UpdateFlow {
  private state: UpdateState
  private auto = false
  private release: PickedRelease | null = null
  private ready: PickedRelease | null = null
  private busy: Promise<void> | null = null
  /** Whether a person waits for the answer; an automatic check fails in silence. */
  private asked = false
  private failed = false
  private timer: NodeJS.Timeout | null = null
  private away: NodeJS.Timeout | null = null

  constructor(private readonly deps: FlowDeps) {
    this.state = { status: 'idle', auto: false }
  }

  getState(): UpdateState {
    return this.state
  }

  /** The page of the newest release found, for a person who installs it by hand. */
  get found(): PickedRelease | null {
    return this.release
  }

  private set(next: DistributiveOmit<UpdateState, 'auto'>): void {
    this.state = { ...next, auto: this.auto }
    this.deps.changed(this.state)
  }

  /** On: check soon after the start and then every few hours. Off: only when asked. */
  setAuto(on: boolean): void {
    this.auto = on
    this.state = { ...this.state, auto: on }
    this.deps.changed(this.state)
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.away) clearInterval(this.away)
    this.away = null
    if (!on || !this.deps.timed) return
    this.schedule(FIRST_CHECK_MS)
    this.away = setInterval(() => void this.installWhenAway(), AWAY_CHECK_MS)
    this.away.unref?.()
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      void this.start().finally(() => {
        if (!this.auto) return
        const waiting = this.state.status === 'ready'
        this.schedule(this.failed ? RETRY_MS : waiting ? READY_CHECK_MS : CHECK_EVERY_MS)
      })
    }, delay)
    this.timer.unref?.()
  }

  /** Asking twice at once is one check. */
  check(): Promise<void> {
    this.asked = true
    return this.start()
  }

  private start(): Promise<void> {
    if (this.state.status === 'installing') return Promise.resolve()
    this.busy ??= this.run().finally(() => {
      this.busy = null
      this.asked = false
    })
    return this.busy
  }

  /** The person wants other versions now: a found or downloaded one may no longer be right. */
  async startOver(): Promise<void> {
    await this.busy
    if (this.state.status === 'installing') return
    this.ready = null
    this.release = null
    this.set({ status: 'idle' })
    if (this.auto && this.deps.timed) await this.check()
  }

  private async run(): Promise<void> {
    // A downloaded update stays offered while looking for a newer one.
    const ready = this.ready
    const before = this.state
    this.failed = false
    if (!ready) this.set({ status: 'checking' })
    let release: PickedRelease | null
    try {
      release = await this.deps.find()
    } catch (error) {
      this.failed = true
      if (ready) return
      const message = error instanceof UnclearAnswer ? CHECK_UNCLEAR : CHECK_FAILED
      this.set(this.asked ? { status: 'error', message } : before)
      return
    }
    if (ready && (!release || release.version === ready.version)) return
    this.release = release
    if (!release) {
      this.set({ status: 'current' })
      await this.deps.cleanUp().catch(() => undefined)
      return
    }
    const { version } = release
    const { install } = this.deps
    if (install.kind === 'manual') {
      this.set({ status: 'available', version, reason: install.reason })
      return
    }
    this.ready = null
    this.set({ status: 'downloading', version, percent: 0 })
    try {
      await this.deps.download(release, (percent) => {
        const whole = Math.max(0, Math.min(100, Math.floor(percent)))
        if (this.state.status === 'downloading' && whole !== this.state.percent) {
          this.set({ status: 'downloading', version, percent: whole })
        }
      })
    } catch {
      this.failed = true
      this.set({ status: 'error', message: DOWNLOAD_FAILED, version })
      return
    }
    this.ready = release
    this.set({ status: 'ready', version })
  }

  /** Whether quitting now should install first. */
  installsOnQuit(): boolean {
    const { install } = this.deps
    return (
      this.auto &&
      this.state.status === 'ready' &&
      install.kind !== 'manual' &&
      install.installOnQuit
    )
  }

  /**
   * What a person asks for: looks once more first, so a release that came out after the download
   * goes in now instead of in a second update after the restart.
   */
  async installNewest(): Promise<void> {
    if (this.state.status !== 'ready') return
    await this.start()
    await this.install(true)
  }

  /** Nobody has to press anything: once everybody is away, the download goes in by itself. */
  private async installWhenAway(): Promise<void> {
    const free = (): boolean =>
      this.installsOnQuit() && !!this.ready && this.deps.mayRestart(this.ready)
    if (!free()) return
    await this.start()
    // Looking for a newer one, and getting it, took a while.
    if (free()) await this.install(true, true).catch(() => undefined)
  }

  /** Only a finished download can be installed. `restart` brings the app back afterwards. */
  async install(restart: boolean, byItself = false): Promise<void> {
    const release = this.ready
    if (!release || this.state.status !== 'ready') return
    this.set({ status: 'installing', version: release.version })
    try {
      await this.deps.apply(release, restart, byItself)
    } catch {
      this.ready = null
      this.set({ status: 'error', message: INSTALL_FAILED, version: release.version })
      throw new Error(INSTALL_FAILED)
    }
  }
}

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never
