import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { app, session, utilityProcess, type UtilityProcess } from 'electron'
import type { SpeechState } from '../../shared/ipc'
import { downloadTo } from '../download'
import { applyProxy } from '../proxy'
import { fileHash } from '../util/updateFiles'
import { SAMPLE_RATE, splitAtSilence } from './decode'
import {
  MODEL_BYTES,
  MODEL_FILES,
  MODEL_FOLDER,
  MODEL_URL,
  isModelUrl,
  type SpeechReply,
  type SpeechRequest,
} from './model'

/** The native runtime next to the app (electron-builder.yml), or in node_modules. */
const nativeRuntime = (): string => {
  const name = 'onnxruntime_binding.node'
  return app.isPackaged
    ? join(process.resourcesPath, 'onnxruntime', name)
    : join(
        app.getAppPath(),
        'node_modules/onnxruntime-node/bin/napi-v6',
        process.platform,
        process.arch,
        name,
      )
}

const FILES = Object.values(MODEL_FILES)
/**
 * The process that knows the model goes after this long without work, and its memory with it: more
 * than everything else in Atrium together. Voice messages that wait come right after each other.
 */
const IDLE_MS = 15_000
/**
 * After someone talked, or is about to. Longer than hands-free listens at once, so it stays while
 * that waits for its name: loading takes seconds.
 */
const TALK_MS = 90_000
const MAX_SECONDS = 30 * 60
/** Stays free on the disk, next to the model. */
const SPARE_BYTES = 1024 ** 3

/** Speech to text on this computer: the model on disk, and the process that uses it. */
export class Speech {
  private state: SpeechState = { status: 'none' }
  private stopDownload: AbortController | null = null
  private worker: UtilityProcess | null = null
  /** Off after a crash: WebAssembly is slower, but works everywhere. */
  private native = true
  private idle: NodeJS.Timeout | null = null
  /** Until when somebody may go on talking. */
  private talkUntil = 0
  /** One part at a time: two would be no faster together. */
  private last: Promise<unknown> = Promise.resolve()
  private readonly found: Promise<void>

  constructor(
    private readonly root: string,
    private readonly changed: (state: SpeechState) => void,
  ) {
    this.found = this.look()
  }

  private get folder(): string {
    return join(this.root, MODEL_FOLDER)
  }

  private set(state: SpeechState): void {
    this.state = state
    this.changed(state)
  }

  private async look(): Promise<void> {
    const sizes = await Promise.all(
      FILES.map((f) =>
        stat(join(this.folder, f.name)).then(
          (s) => s.size === f.size,
          () => false,
        ),
      ),
    )
    if (sizes.every(Boolean)) this.set({ status: 'ready' })
  }

  async getState(): Promise<SpeechState> {
    await this.found
    return this.state
  }

  /** Gets the model. The state says how far it is, and what went wrong. */
  async download(): Promise<void> {
    await this.found
    if (this.state.status === 'ready' || this.stopDownload) return
    const stop = new AbortController()
    this.stopDownload = stop
    const partName = `${MODEL_FOLDER}.part`
    const part = join(this.root, partName)
    this.set({ status: 'downloading', percent: 0 })
    try {
      // Remove any older revision or stale folders, while keeping partial files of this revision.
      await this.cleanOthers(partName)
      await mkdir(part, { recursive: true })
      const existing = await this.existingBytes(part)
      const disk = await statfs(part)
      const needed = Math.max(0, MODEL_BYTES - existing) + SPARE_BYTES
      if (disk.bavail * disk.bsize < needed) {
        throw new Error('There is not enough room on the disk for the speech model.')
      }
      const initialPercent = Math.min(99, Math.floor((existing / MODEL_BYTES) * 100))
      if (initialPercent > 0) this.set({ status: 'downloading', percent: initialPercent })
      await this.fetchAll(part, stop.signal)
      await rename(part, this.folder)
      this.set({ status: 'ready' })
    } catch (error) {
      if (stop.signal.aborted) {
        await rm(this.root, { recursive: true, force: true }).catch(() => undefined)
        this.set({ status: 'none' })
      } else {
        console.warn('Speech model:', error)
        const known = error instanceof Error && error.message.startsWith('There is not')
        this.set({
          status: 'none',
          error: known
            ? error.message
            : 'Could not download the speech model. Check your connection and try again.',
        })
      }
    } finally {
      this.stopDownload = null
    }
  }

  private async cleanOthers(keep: string): Promise<void> {
    const entries = await readdir(this.root).catch(() => [] as string[])
    await Promise.all(
      entries
        .filter((name) => name !== keep)
        .map((name) => rm(join(this.root, name), { recursive: true, force: true })),
    )
  }

  private async existingBytes(part: string): Promise<number> {
    let total = 0
    for (const f of FILES) {
      const file = join(part, f.name)
      const size = await stat(file).then(
        (s) => (s.isFile() ? s.size : -1),
        () => 0,
      )
      if (size < 0 || size > f.size) {
        await rm(file, { recursive: true, force: true }).catch(() => undefined)
      } else {
        total += size
      }
    }
    return total
  }

  private async fetchAll(part: string, signal: AbortSignal): Promise<void> {
    const ses = session.fromPartition('speech-model', { cache: false })
    ses.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !isModelUrl(details.url) })
    })
    await applyProxy(ses)
    let before = 0
    for (const f of FILES) {
      const file = join(part, f.name)
      const size = await stat(file).then(
        (s) => (s.isFile() ? s.size : 0),
        () => 0,
      )
      if (size === f.size && (await fileHash(file, 'sha256', 'hex')) === f.sha256) {
        before += f.size
        const percent = Math.floor((before / MODEL_BYTES) * 100)
        if (this.state.status === 'downloading' && percent > this.state.percent) {
          this.set({ status: 'downloading', percent })
        }
        continue
      }
      if (size >= f.size) {
        await rm(file, { force: true }).catch(() => undefined)
      }
      await downloadTo(ses, `${MODEL_URL}/${f.name}`, {
        file,
        limit: f.size,
        allowUrl: isModelUrl,
        resume: size > 0 && size < f.size,
        signal,
        progress: (bytes) => {
          const percent = Math.floor(((before + bytes) / MODEL_BYTES) * 100)
          if (this.state.status === 'downloading' && percent > this.state.percent) {
            this.set({ status: 'downloading', percent })
          }
        },
      })
      if ((await fileHash(file, 'sha256', 'hex')) !== f.sha256) {
        await rm(file, { force: true }).catch(() => undefined)
        throw new Error(`${f.name} is not the file it should be.`)
      }
      if (signal.aborted) throw new Error('The download was stopped.')
      before += f.size
    }
  }

  /** Stops a download, or removes the model. */
  async remove(): Promise<void> {
    await this.found
    if (this.stopDownload) return this.stopDownload.abort()
    this.stop()
    await rm(this.root, { recursive: true, force: true })
    this.set({ status: 'none' })
  }

  /**
   * `heard` gets the text up to now, each time there is more of it. No samples at all only gets the
   * model ready, for someone who is about to talk. `latin` is for what was just said to hands-free,
   * and `names` are those that can be in it.
   */
  async transcribe(
    samples: unknown,
    heard: (sofar: string) => void,
    latin = false,
    names: string[] = [],
  ): Promise<string> {
    if (!(samples instanceof Float32Array)) throw new Error('Could not read this voice message.')
    if (samples.length > MAX_SECONDS * SAMPLE_RATE) {
      throw new Error('This recording is longer than half an hour.')
    }
    // Each part waits for its own turn, so a sentence that is said now goes before the rest of a
    // long recording. A copy, because a view would send the whole recording along.
    let text = ''
    for (const part of splitAtSilence(samples)) {
      const more = await this.queue(part.slice(), latin, names)
      if (!more) continue
      text = text ? `${text} ${more}` : more
      heard(text)
    }
    return text
  }

  private queue(samples: Float32Array, latin: boolean, names: string[]): Promise<string> {
    const job = this.last.then(() => this.run(samples, latin, names))
    this.last = job.catch(() => undefined)
    return job
  }

  private async run(samples: Float32Array, latin: boolean, names: string[]): Promise<string> {
    if ((await this.getState()).status !== 'ready') {
      throw new Error('Download the speech model in Settings first.')
    }
    if (this.idle) clearTimeout(this.idle)
    const talking = latin || samples.length === 0
    const { native } = this
    try {
      return await this.ask(samples, latin, names).catch((error: unknown) => {
        if (native === this.native) throw error
        return this.ask(samples, latin, names)
      })
    } finally {
      if (talking) this.talkUntil = Date.now() + TALK_MS
      // A voice message in between does not take the model away from someone who is talking.
      this.idle = setTimeout(() => this.stop(), Math.max(IDLE_MS, this.talkUntil - Date.now()))
    }
  }

  private ask(samples: Float32Array, latin: boolean, names: string[]): Promise<string> {
    const worker = (this.worker ??= this.start())
    return new Promise<string>((resolve, reject) => {
      const gone = (): void => {
        worker.off('message', answer)
        reject(new Error('Could not turn this into text.'))
      }
      const answer = (reply: SpeechReply): void => {
        worker.off('exit', gone)
        if ('text' in reply) return resolve(reply.text)
        console.warn('Speech:', reply.error)
        this.stop()
        gone()
      }
      worker.once('exit', gone)
      worker.once('message', answer)
      worker.postMessage({ folder: this.folder, samples, latin, names } satisfies SpeechRequest)
    })
  }

  private start(): UtilityProcess {
    const worker = utilityProcess.fork(
      join(__dirname, 'speech.js'),
      [this.native ? nativeRuntime() : ''],
      {
        serviceName: 'Atrium speech',
      },
    )
    worker.once('exit', () => {
      // After stop() it is another one, or none.
      if (this.worker !== worker) return
      this.worker = null
      this.native = false
    })
    return worker
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    this.worker?.kill()
    this.worker = null
  }
}
