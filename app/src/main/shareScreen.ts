import { release } from 'node:os'
import { desktopCapturer, session, type DesktopCapturerSource } from 'electron'
import type { ShareSource } from '../shared/ipc'
import { sourcesOf, systemAsks } from './util/shareSources'
import { isTrustedPage } from './util/urls'

/** From the choice of a person until the page asks for it. */
const CHOICE_MS = 10_000

/**
 * Sharing a screen or window in a call. The page only gets what a person picked just before: from
 * the list of the system where that has one (Wayland, macOS 15), and else from the one in Atrium.
 */
export class ShareScreen {
  private found: DesktopCapturerSource[] = []
  private chosen: DesktopCapturerSource | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly system = systemAsks(process.platform, release(), process.env)

  constructor(private readonly origins: string[]) {}

  start(): void {
    session.defaultSession.setDisplayMediaRequestHandler(
      (request, give) => {
        const { frame } = request
        const own =
          !!frame &&
          frame === frame.top &&
          isTrustedPage(frame.url, this.origins) &&
          request.userGesture
        if (!own) return give(null)
        void this.pick().then(
          (source) => give(source ? { video: source } : null),
          () => give(null),
        )
      },
      { useSystemPicker: true },
    )
  }

  /** What there is to share, or null when the system asks that itself. */
  async sources(pictures: boolean): Promise<ShareSource[] | null> {
    if (this.system) return null
    const found = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: pictures ? { width: 320, height: 200 } : { width: 0, height: 0 },
    })
    // What was shown without pictures can still be picked.
    const before = pictures ? this.found : []
    this.found = [...found, ...before.filter((b) => !found.some((s) => s.id === b.id))]
    return sourcesOf(found)
  }

  /** The list stays: when a screen gives no picture, the page asks for the same one again. */
  choose(id: string): void {
    this.chosen = this.found.find((s) => s.id === id) ?? null
    clearTimeout(this.timer)
    this.timer = setTimeout(() => (this.chosen = null), CHOICE_MS)
  }

  private async pick(): Promise<DesktopCapturerSource | null> {
    if (this.system) {
      // On Wayland this opens the list of the system, and gives the one that was picked there.
      const [picked] = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 0, height: 0 },
      })
      return picked ?? null
    }
    const { chosen } = this
    this.chosen = null
    return chosen
  }
}
