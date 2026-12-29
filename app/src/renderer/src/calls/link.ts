import { ApiError } from '@/api/client'
import type { AtriumClient } from '@/api/http'
import { packFrames, readFrames, SIGNAL, VIDEO, type Frame } from './frames'

/** More than this waits only when the line is too slow; pictures are dropped then. */
const MOST_WAITING = 120_000
const SOUND_WAITING = 16_000
const TRY_AGAIN = 400

export interface LinkHandlers {
  frame(frame: Frame): void
  signal(message: unknown): void
  /** Pictures were left out, so the next one has to be a whole one. */
  dropped(): void
}

/**
 * Carries one call between this window and the core. It asks for what is new over and over, and
 * sends what is ready as soon as the last piece arrived, so a slow line gets fewer, larger pieces.
 */
export class Link {
  private over = new AbortController()
  private waiting: Frame[] = []
  private signals: Frame[] = []
  private sending = false
  /** A picture got lost, and what builds on it only shows as noise. The next whole one ends that. */
  private broken = false
  private acked = 0
  private sent = 0

  constructor(
    private api: Pick<AtriumClient, 'callMedia' | 'sendCallMedia'>,
    private id: string,
    private client: string,
    private on: LinkHandlers,
  ) {
    void this.listen()
  }

  close(): void {
    this.over.abort()
    this.waiting = []
  }

  signal(message: unknown): void {
    this.sent += 1
    const data = new TextEncoder().encode(JSON.stringify(message))
    this.signals.push({ kind: SIGNAL, stamp: this.sent, data })
    void this.flush()
  }

  send(frame: Frame): void {
    if (this.over.signal.aborted) return
    if (frame.kind === VIDEO) {
      if (this.broken && !frame.key) return
      const waits = this.size(true)
      // One large picture on its own, such as the first of a screen, always goes.
      if (waits > 0 && waits + frame.data.length > MOST_WAITING) {
        this.lose()
        return
      }
      this.broken = false
    } else {
      // Old sound is worth nothing: half a second is the most that waits.
      while (this.size(false) > SOUND_WAITING)
        this.waiting.splice(
          this.waiting.findIndex((f) => f.kind !== VIDEO),
          1,
        )
    }
    this.waiting.push(frame)
    void this.flush()
  }

  private lose(): void {
    this.waiting = this.waiting.filter((f) => f.kind !== VIDEO)
    this.broken = true
    this.on.dropped()
  }

  private size(video: boolean): number {
    return this.waiting.reduce((n, f) => ((f.kind === VIDEO) === video ? n + f.data.length : n), 0)
  }

  private get gone(): boolean {
    return this.over.signal.aborted
  }

  private async flush(): Promise<void> {
    if (this.sending) return
    this.sending = true
    try {
      while (!this.gone && this.signals.length + this.waiting.length > 0) {
        const signals = [...this.signals]
        const frames = [...signals, ...this.waiting]
        this.waiting = []
        try {
          await this.api.sendCallMedia(this.id, this.client, packFrames(frames), this.over.signal)
          this.signals = this.signals.filter((s) => !signals.includes(s))
        } catch (error) {
          if (this.stops(error)) return
          // Sound and pictures of then are too late; a signal is sent again until it is there.
          if (frames.some((f) => f.kind === VIDEO)) this.lose()
          await this.pause()
        }
      }
    } finally {
      this.sending = false
    }
  }

  private async listen(): Promise<void> {
    while (!this.gone) {
      try {
        const got = await this.api.callMedia(this.id, this.client, this.acked, this.over.signal)
        for (const frame of readFrames(got)) {
          if (this.gone) return
          if (frame.kind !== SIGNAL) this.on.frame(frame)
          else if (frame.stamp > this.acked) {
            this.acked = frame.stamp
            this.on.signal(JSON.parse(new TextDecoder().decode(frame.data)))
          }
        }
      } catch (error) {
        if (this.stops(error)) return
        await this.pause()
      }
    }
  }

  /** The core says that this call is over or belongs to another app. */
  private stops(error: unknown): boolean {
    return this.gone || (error instanceof ApiError && [404, 409, 410].includes(error.status))
  }

  private pause(): Promise<void> {
    return new Promise((r) => setTimeout(r, TRY_AGAIN))
  }
}
