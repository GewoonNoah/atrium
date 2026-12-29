import {
  knownOnly,
  readLocal,
  readMessage,
  usableCandidate,
  writeRemote,
  type InitialSetup,
  type MediaContent,
  type NegotiateChannels,
  type Section,
  type TgMessage,
} from './tgcalls'

const AUDIO_BIT_RATE = 32_000
const VIDEO_BIT_RATE = 1_200_000
/** Small letters need more. The browser sends less over a slow line. */
const SCREEN_BIT_RATE = 2_500_000
/** How long a line may be gone before a new way is searched, and before the call is given up. */
const SEARCH_AFTER = 2000
const GIVE_UP_AFTER = 20_000
/** The caller waits this long for the first channels of the other side before it changes its own. */
const FIRST_TURN = 10_000
/** Messages can overtake each other on the way by about this much. */
const OVERTOOK = 1000

export interface PeerStart {
  outgoing: boolean
  p2p: boolean
  servers: { urls: string[]; username?: string; credential?: string }[]
}

export interface PeerHandlers {
  /** For the other app. */
  send(message: TgMessage): void
  connected(): void
  lost(): void
  /** Sound or picture of the other person. */
  track(track: MediaStreamTrack): void
  state(state: { muted: boolean; video: boolean; rotation: number }): void
}

const isRtx = (p: { name: string }): boolean => p.name.toLowerCase() === 'rtx'

/**
 * A Telegram call: sound and picture go straight between this window and the other person's app.
 * Either side can offer its channels at any moment. When both do so at once, the offer of the
 * caller goes first.
 */
export class Peer {
  private pc: RTCPeerConnection
  private data: RTCDataChannel | null = null
  private camera: RTCRtpTransceiver | null = null
  private work: Promise<void> = Promise.resolve()
  private setup: InitialSetup | null = null
  /** Came before the setup of the other side, without which it means nothing. */
  private early: NegotiateChannels[] = []
  private candidates: string[] = []
  /** What each side sends: by the name of the channel here, and by the number of the stream. */
  private own = new Map<string, MediaContent>()
  private accepted = new Map<string, MediaContent>()
  private theirs = new Map<string, { content: MediaContent; live: boolean }>()
  private offering = ''
  /** Every exchange that was offered here or answered. */
  private seen = new Set<string>()
  /** An offer that came while the one from here still waited for its answer. */
  private kept: NegotiateChannels | null = null
  private changed = true
  private restart = false
  private answered = false
  private heardOffer = false
  private saidUfrag = ''
  private version = 1
  private began = Date.now()
  private wasConnected = false
  private closed = false
  private timers = new Set<ReturnType<typeof setTimeout>>()
  private searching: ReturnType<typeof setTimeout>[] = []
  private media = { muted: false, video: false }
  private screen = false

  constructor(
    private start: PeerStart,
    mic: MediaStreamTrack,
    camera: MediaStreamTrack | null,
    muted: boolean,
    private on: PeerHandlers,
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: start.servers,
      iceTransportPolicy: start.p2p ? 'all' : 'relay',
      bundlePolicy: 'max-bundle',
    })
    this.pc.addTransceiver(mic, { direction: 'sendonly' })
    if (camera) this.addCamera(camera)
    this.media = { muted, video: !!camera }
    if (start.outgoing) this.hear(this.pc.createDataChannel('data'))
    this.pc.ondatachannel = ({ channel }) => this.hear(channel)
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate?.candidate)
        on.send({ '@type': 'Candidates', candidates: [{ sdpString: candidate.candidate }] })
    }
    this.pc.ontrack = ({ track }) => on.track(track)
    this.pc.onconnectionstatechange = () => this.watch()
    if (start.outgoing) this.offerSoon()
  }

  close(): void {
    this.closed = true
    for (const t of this.timers) clearTimeout(t)
    this.pc.close()
  }

  /** Something the other app said. */
  receive(raw: unknown): void {
    const message = readMessage(raw)
    if (message) this.then(() => this.take(message))
  }

  setMuted(muted: boolean): void {
    this.media.muted = muted
    this.tell()
  }

  /** Also for a screen: the other app shows whatever comes over this line. */
  setCamera(track: MediaStreamTrack | null, screen: boolean): void {
    this.media.video = !!track
    this.then(async () => {
      this.screen = screen
      if (this.camera) {
        await this.camera.sender.replaceTrack(track)
        await this.limit()
      } else if (track) {
        this.addCamera(track)
        this.changed = true
        await this.offer()
      }
    })
    this.tell()
  }

  private addCamera(track: MediaStreamTrack): void {
    this.camera = this.pc.addTransceiver(track, { direction: 'sendonly' })
    const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? []
    const wanted = ['video/h264', 'video/vp8', 'video/rtx'].flatMap((type) =>
      codecs.filter((c) => c.mimeType.toLowerCase() === type),
    )
    // Firefox and older versions of Safari do not let a page choose.
    if (wanted.length > 0) this.camera.setCodecPreferences?.(wanted)
  }

  /** One thing at a time: a description that is half set cannot be changed. */
  private then(run: () => void | Promise<void>): void {
    this.work = this.work
      .then(() => (this.closed ? undefined : run()))
      .catch((error: unknown) => {
        if (!this.closed) console.error('A step of the call went wrong', error)
      })
  }

  private after(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      run()
    }, ms)
    this.timers.add(timer)
    return timer
  }

  private offerSoon(): void {
    this.then(() => this.offer())
  }

  private async take(message: TgMessage): Promise<void> {
    switch (message['@type']) {
      case 'InitialSetup': {
        this.setup = message
        const early = this.early
        this.early = []
        for (const m of early) await this.channels(m)
        return
      }
      case 'NegotiateChannels':
        if (this.setup) return this.channels(message)
        this.early.push(message)
        return
      case 'Candidates':
        for (const { sdpString } of message.candidates) {
          const line = usableCandidate(sdpString)
          if (line && this.candidates.length < 256) this.candidates.push(line)
        }
        return this.addCandidates()
      case 'MediaState':
        this.on.state({
          muted: message.muted,
          // A screen comes as a picture of its own, and is the last one that came.
          video: message.videoState === 'active' || message.screencastState === 'active',
          rotation: message.screencastState === 'active' ? 0 : message.videoRotation,
        })
    }
  }

  private async channels(message: NegotiateChannels): Promise<void> {
    if (this.offering && message.exchangeId === this.offering) {
      for (const c of message.contents) this.accepted.set(c.ssrc, c)
      await this.pc.setRemoteDescription({ type: 'answer', sdp: this.remote() })
      this.offering = ''
      await this.settled()
      // The other side offers again when it gave way. Only an offer that overtook its answer stays.
      if (this.kept) this.after(OVERTOOK, () => this.then(() => this.takeKept()))
      return this.offer()
    }
    // An answer to something that was taken back is no offer: answering it would go on for ever.
    if (this.seen.has(message.exchangeId)) return
    if (this.offering && this.start.outgoing) {
      // Both offered at once, and the caller goes first.
      this.kept = message
      return
    }
    this.seen.add(message.exchangeId)
    this.kept = null
    if (this.offering) {
      await this.pc.setLocalDescription({ type: 'rollback' })
      this.offering = ''
      this.changed = true
    }
    this.heardOffer = true
    for (const known of this.theirs.values()) known.live = false
    for (const c of message.contents) {
      const content = knownOnly(c)
      if (content.payloadTypes.length > 0) this.theirs.set(c.ssrc, { content, live: true })
    }
    await this.pc.setRemoteDescription({ type: 'offer', sdp: this.remote(true) })
    await this.pc.setLocalDescription()
    const local = this.said()
    this.on.send({
      '@type': 'NegotiateChannels',
      exchangeId: message.exchangeId,
      contents: message.contents.flatMap((c) => {
        const section = local.find((s) => s.mid === `r${c.ssrc}`)
        if (!section?.content || section.direction !== 'recvonly') return []
        return [{ ...section.content, ssrc: c.ssrc, ssrcGroups: c.ssrcGroups }]
      }),
    })
    this.answered = true
    await this.settled()
    await this.offer()
  }

  private async takeKept(): Promise<void> {
    if (this.kept) await this.channels(this.kept)
  }

  /** Tells the other side what this one sends, when that changed. */
  private async offer(): Promise<void> {
    if (!this.changed || this.offering || this.closed) return
    // Who is called first answers the caller.
    if (!this.start.outgoing && !this.answered) return
    const wait = this.began + FIRST_TURN - Date.now()
    if (this.start.outgoing && this.own.size > 0 && !this.heardOffer && !this.restart && wait > 0) {
      this.after(wait, () => this.offerSoon())
      return
    }
    this.changed = false
    await this.pc.setLocalDescription(await this.pc.createOffer({ iceRestart: this.restart }))
    this.restart = false
    const contents: MediaContent[] = []
    for (const { mid, kind, content } of this.said()) {
      if (kind === 'application' || !content || this.isTheirs(mid)) continue
      this.own.set(mid, content)
      contents.push(content)
    }
    const [id = 1] = crypto.getRandomValues(new Uint32Array(1))
    this.offering = String(id >>> 1 || 1) // zero is no number, and it has to fit a signed one
    this.seen.add(this.offering)
    this.on.send({ '@type': 'NegotiateChannels', exchangeId: this.offering, contents })
  }

  /** Reads what was just set here, and tells the other side how to get here when that is new. */
  private said(): Section[] {
    const local = readLocal(this.pc.localDescription?.sdp ?? '')
    if (local.ufrag !== this.saidUfrag) {
      this.saidUfrag = local.ufrag
      const setup = this.start.outgoing ? 'actpass' : 'passive'
      this.on.send({
        '@type': 'InitialSetup',
        ufrag: local.ufrag,
        pwd: local.pwd,
        renomination: false,
        fingerprints: local.fingerprints.map((f) => ({ ...f, setup })),
      })
    }
    return local.sections
  }

  private isTheirs(mid: string): boolean {
    return mid.startsWith('r') && this.theirs.has(mid.slice(1))
  }

  /** The other side as a description: every channel here in the same order, and theirs that are new. */
  private remote(offers = false): string {
    const sections: Section[] = readLocal(this.pc.localDescription?.sdp ?? '').sections.map((s) => {
      if (s.kind === 'application') return s
      const theirs = this.isTheirs(s.mid) && this.theirs.get(s.mid.slice(1))
      if (theirs)
        return {
          ...s,
          content: theirs.content,
          direction: theirs.live ? 'sendonly' : 'inactive',
        }
      const own = this.own.get(s.mid) ?? s.content
      const taken = own && this.accepted.get(own.ssrc)
      const content = own && taken && both(own, taken)
      return content
        ? { ...s, content, direction: 'recvonly' }
        : { ...s, content: own, direction: 'inactive' }
    })
    if (offers) {
      const there = new Set(sections.map((s) => s.mid))
      for (const [ssrc, { content, live }] of this.theirs)
        if (live && !there.has(`r${ssrc}`))
          sections.push({ mid: `r${ssrc}`, kind: content.type, direction: 'sendonly', content })
      if (!sections.some((s) => s.kind === 'application'))
        sections.push({ mid: 'data', kind: 'application', direction: 'sendrecv', content: null })
    }
    this.version += 1
    const role = this.start.outgoing ? 'passive' : 'active'
    return writeRemote(this.setup as InitialSetup, role, sections, this.version)
  }

  private async settled(): Promise<void> {
    await this.addCandidates()
    await this.limit()
  }

  private async limit(): Promise<void> {
    const video = this.screen ? SCREEN_BIT_RATE : VIDEO_BIT_RATE
    for (const { sender } of this.pc.getTransceivers()) {
      if (!sender.track) continue
      const parameters = sender.getParameters()
      const [encoding] = parameters.encodings ?? []
      if (!encoding) continue
      encoding.maxBitrate = sender.track.kind === 'audio' ? AUDIO_BIT_RATE : video
      // Only a wish: the call works without it.
      await sender.setParameters(parameters).catch(() => undefined)
    }
  }

  private async addCandidates(): Promise<void> {
    if (!this.pc.remoteDescription || this.pc.signalingState !== 'stable') return
    const lines = this.candidates
    this.candidates = []
    for (const candidate of lines)
      await this.pc.addIceCandidate({ candidate, sdpMLineIndex: 0 }).catch(() => undefined)
  }

  private hear(channel: RTCDataChannel): void {
    if (channel.label !== 'data') return
    this.data = channel
    channel.binaryType = 'arraybuffer'
    channel.onopen = () => this.tell()
    channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      try {
        const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
        this.receive(JSON.parse(text))
      } catch {
        // Not something the apps say to each other.
      }
    }
  }

  /** Says whether the microphone and the camera are on. */
  private tell(): void {
    if (this.closed) return
    const state: TgMessage = {
      '@type': 'MediaState',
      muted: this.media.muted,
      videoState: this.media.video ? 'active' : 'inactive',
      videoRotation: 0,
      screencastState: 'inactive',
      lowBattery: false,
    }
    if (this.data?.readyState === 'open') this.data.send(JSON.stringify(state))
    else if (this.wasConnected) this.on.send(state)
  }

  private watch(): void {
    const state = this.pc.connectionState
    if (this.closed) return
    if (state === 'connected') {
      for (const t of this.searching) clearTimeout(t)
      this.searching = []
      if (this.wasConnected) return
      this.wasConnected = true
      this.on.connected()
      this.tell()
    } else if (state === 'disconnected' || state === 'failed') {
      if (this.searching.length > 0) return
      this.searching = [this.after(GIVE_UP_AFTER, () => this.on.lost())]
      // Only the caller does this, so the two never search at once.
      if (this.start.outgoing)
        this.searching.push(
          this.after(state === 'failed' ? 0 : SEARCH_AFTER, () => {
            this.changed = this.restart = true
            this.offerSoon()
          }),
        )
    }
  }
}

/** What was offered and taken, in the order of the taker. Null when there is nothing left. */
function both(own: MediaContent, taken: MediaContent): MediaContent | null {
  const payloadTypes = taken.payloadTypes.filter((p) =>
    own.payloadTypes.some((o) => o.id === p.id && o.name.toLowerCase() === p.name.toLowerCase()),
  )
  if (!payloadTypes.some((p) => !isRtx(p))) return null
  const rtpExtensions = taken.rtpExtensions.filter((e) =>
    own.rtpExtensions.some((o) => o.id === e.id && o.uri === e.uri),
  )
  return { ...own, payloadTypes, rtpExtensions }
}
