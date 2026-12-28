import { Both } from '@/api/both'
import { openReconnectingStream } from '@/api/stream'
import type { StreamHandle } from '@/api/client'
import type { Health } from '@/api/types'
import { webShowsBoth } from '@/features/sync/both'
import { mailHere, useHome, type MailAsk, type MailState } from '@/lib/home'
import { useStore } from '@/store'
import { useCalendar } from '@/store/calendar'
import { computers } from './account'
import { sessionEnded } from './runtime'
import type { WebSession } from './session'
import { Tunnel } from './tunnel'

/**
 * Mail and the window of the app (with the keys for AI and GIFs) are only on a computer. When the chats
 * come from an always-on Atrium, this page keeps a second connection to a computer for those. Calendars
 * are in one of the two.
 */

/** What GET /v1/web says. */
interface Info {
  /** It has a window that can do things for this page. */
  window: boolean
  mail: boolean
  /** Not there in an older Atrium. */
  mail_ask?: MailAsk
  has_calendar?: boolean
  /** Calendars are connected there. An older Atrium does not say it. */
  calendars?: boolean
}

interface Candidate {
  tunnel: Tunnel
  mail: MailState
  window: boolean
  ask?: MailAsk
  hasCalendar?: boolean
  calendars?: boolean
}

const LOOK_MS = 20_000
/** While the computer asks the person whether mail may be here. */
const ASKED_MS = 3000
/** While all is well, only to notice that mail was switched off. */
const CHECK_MS = 60_000
const ANSWER_MS = 25_000

const RANK: Record<MailState, number> = { here: 4, off: 3, old: 2, away: 1, looking: 0 }

/** The best place for mail; with the same, the one that came first. */
export const best = <T extends { mail: MailState }>(list: readonly T[]): T | null =>
  list.reduce<T | null>((a, b) => (a && RANK[a.mail] >= RANK[b.mail] ? a : b), null)

/** These paths go to the computer; everything else to where the chats are. */
export const isForHome = (path: string): boolean => /^\/v1\/(mail|web)(\/|\?|$)/.test(path)

const isCalendar = (path: string): boolean => /^\/v1\/calendar(\/|\?|$)/.test(path)

type Calendars = Pick<Candidate, 'hasCalendar' | 'calendars'>

/**
 * Whether the calendars come from the always-on Atrium: when there are any, or when no computer has them.
 * Then the first one is connected there.
 */
export const calendarsInCloud = (
  cloud: Calendars | null,
  computer: (Calendars & { mail: MailState }) | null,
): boolean => {
  if (!cloud?.hasCalendar) return false
  // An old one is from before calendars.
  const none = !computer || computer.mail === 'away' || computer.mail === 'old'
  return !!cloud.calendars || none || computer.calendars === false
}

export class Home {
  private at: Tunnel | null = null
  private known = new Map<string, Tunnel>()
  private stream: StreamHandle | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private busy = false
  /** The chats come from an always-on Atrium. Not known until the first look. */
  private alwaysOn: boolean | undefined
  /** What that one last said about itself. */
  private cloud: Candidate | null = null

  constructor(
    private session: WebSession,
    private main: Tunnel,
  ) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.look()
    })
    useHome.subscribe((now, before) => {
      if (now.ask === 'waiting' && before.ask !== 'waiting') void this.look()
    })
  }

  tunnelFor = (path: string): Tunnel => {
    const home = isForHome(path) || (isCalendar(path) && !useHome.getState().cloudCalendars)
    return (home && this.at) || this.main
  }

  /** With the chats of the computer beside those of the Cloud, when the person wants that. */
  readonly transport = new Both(
    {
      fetch: (path, init) => this.tunnelFor(path).fetch(path, init),
      listen: (since) => this.main.listen(since),
    },
    null,
    false,
  )

  /** For a file that is not where the chats of the Cloud are. */
  beside = (): Tunnel | null => (this.at !== this.main && webShowsBoth() ? this.at : null)

  /** Finds the computer, and keeps an eye on it. */
  async look(): Promise<void> {
    if (this.busy) return
    this.busy = true
    clearTimeout(this.timer)
    try {
      if (document.visibilityState === 'visible') this.use(await this.find())
    } catch (error) {
      console.error('Could not look for the computer with your mail', error)
    } finally {
      this.busy = false
      const { mail, ask } = useHome.getState()
      this.timer = setTimeout(
        () => void this.look(),
        mail === 'here' ? CHECK_MS : ask === 'waiting' ? ASKED_MS : LOOK_MS,
      )
    }
  }

  private async find(): Promise<Candidate | null> {
    if (this.alwaysOn === undefined) {
      const res = await this.main.fetch('/v1/health', { method: 'GET' })
      if (!res.ok) throw new Error(`status ${res.status}`)
      this.alwaysOn = ((await res.json()) as Health).always_on ?? false
    }
    if (!this.alwaysOn) return this.ask(this.main)
    const [computer, cloud] = await Promise.all([this.findComputer(), this.ask(this.main)])
    // Without an answer the calendars stay where they were.
    if (cloud.mail !== 'away') this.cloud = cloud
    return computer
  }

  private async findComputer(): Promise<Candidate | null> {
    // The one in use stays as long as it is good, so nothing jumps to another computer.
    const now = this.at && (await this.ask(this.at))
    if (now?.mail === 'here' || now?.ask === 'waiting') return now
    const list = (await computers(this.session)).filter(
      (c) => !c.alwaysOn && c.id !== this.main.host && c.id !== this.at?.host,
    )
    const others = await Promise.all(
      list.map((c) => {
        let tunnel = this.known.get(c.id)
        if (!tunnel) {
          tunnel = new Tunnel(this.session, c.id)
          tunnel.onSignedOut = sessionEnded
          this.known.set(c.id, tunnel)
        }
        return this.ask(tunnel)
      }),
    )
    return best([...(now ? [now] : []), ...others])
  }

  private async ask(tunnel: Tunnel): Promise<Candidate> {
    try {
      const signal = AbortSignal.timeout(ANSWER_MS)
      const res = await tunnel.fetch('/v1/web', { method: 'GET', signal })
      // 403: it does not know this address yet.
      if (res.status === 403 || res.status === 404) return { tunnel, mail: 'old', window: false }
      if (!res.ok) throw new Error(`status ${res.status}`)
      const info = (await res.json()) as Info
      return {
        tunnel,
        mail: info.mail ? 'here' : 'off',
        window: info.window,
        ask: info.mail_ask,
        hasCalendar: info.has_calendar,
        calendars: info.calendars,
      }
    } catch {
      return { tunnel, mail: 'away', window: false }
    }
  }

  private use(found: Candidate | null): void {
    const before = useHome.getState()
    const mail = found?.mail ?? 'away'
    const next = found && mail !== 'away' ? found.tunnel : null
    const moved = next !== this.at
    const cloudCalendars = calendarsInCloud(this.cloud, found)
    this.at = next
    this.transport.setAside(this.beside())
    if (moved) {
      this.stream?.close()
      this.stream = null
    }
    // The changes of the main connection come in with those of the chats.
    if (next && next !== this.main && found) this.stream ??= this.follow(next)
    else {
      this.stream?.close()
      this.stream = null
    }
    for (const [id, tunnel] of this.known) {
      if (tunnel === next) continue
      tunnel.close()
      this.known.delete(id)
    }
    useHome.setState({
      mail,
      ask: (next && found?.ask) ?? null,
      window: next && found?.window ? next.host : null,
      cloudCalendars,
    })
    if (mail === 'here' && (moved || before.mail !== 'here')) void useStore.getState().loadMail()
    // Calendars do not wait for the switch of mail.
    const newPlace = cloudCalendars !== before.cloudCalendars
    if (newPlace || (!cloudCalendars && moved && next && next !== this.main))
      void useCalendar.getState().load()
  }

  private follow(tunnel: Tunnel): StreamHandle {
    const store = useStore.getState
    return openReconnectingStream((since) => tunnel.listen(since), {
      onEvent: (event) => {
        if (event.type === 'calendar.changed') {
          if (!useHome.getState().cloudCalendars) useCalendar.getState().changed()
          void this.look() // they may have moved
        } else if (event.type.startsWith('mail.')) {
          if (mailHere()) store().mailEvent(event)
        } else if (event.type === 'hello' && (event.data as { resync?: boolean }).resync) {
          useCalendar.getState().changed()
          if (mailHere()) void store().loadMail()
        }
      },
      onStatus: () => undefined,
    })
  }
}
