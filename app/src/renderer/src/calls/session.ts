import type { AtriumClient } from '@/api/http'
import type { Call } from '@/api/types'
import { AUDIO, VIDEO } from './frames'
import { Link } from './link'
import { Peer, type PeerStart } from './peer'
import { openScreen, sendCamera, type Camera, type Screen } from './picture'
export { canEncode } from './picture'
import { openSound, type Sound } from './sound'

export interface PeerState {
  muted: boolean
  video: boolean
  rotation: number
}

export interface SessionHandlers {
  /** What the other person does with their microphone and camera, when only this window hears it. */
  peer(state: PeerState): void
  /** Their picture, for a video element. Pictures that come through the core are on the canvas. */
  video(stream: MediaStream): void
  /** The own camera stopped working. */
  cameraFailed(): void
  /** There is no sound at all, so the call is of no use. */
  soundFailed(): void
}

/** The sound and picture of one call in this window. */
export class Session {
  /** Shows the other person when the pictures come through the core. It lives as long as the call. */
  readonly canvas = document.createElement('canvas')
  private link: Link
  private sound: Sound | null = null
  private screen: Screen | null = null
  private sending: Camera | null = null
  private peer: Peer | null = null
  private voice: HTMLAudioElement | null = null
  private camera: MediaStream | null = null
  private muted = false
  private closed = false

  constructor(
    api: AtriumClient,
    private call: Call,
    client: string,
    private mic: MediaStream,
    camera: MediaStream | null,
    private on: SessionHandlers,
  ) {
    this.camera = camera
    this.link = new Link(api, call.id, client, {
      frame: (frame) => {
        if (frame.kind === AUDIO) this.sound?.play(frame)
        else if (frame.kind === VIDEO) this.screen?.show(frame)
      },
      signal: (message) => this.signal(message),
      dropped: () => this.sending?.slow(),
    })
    if (call.media === 'frames') {
      this.screen = openScreen(this.canvas)
      if (camera) this.startSending(camera)
      openSound(mic, (frame) => !this.muted && this.link.send(frame)).then(
        (sound) => {
          if (this.closed) sound.close()
          else this.sound = sound
        },
        (error: unknown) => {
          console.error('The sound of a call could not start', error)
          if (!this.closed) this.on.soundFailed()
        },
      )
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    for (const t of this.mic.getAudioTracks()) t.enabled = !muted
    this.peer?.setMuted(muted)
  }

  /** Sends another picture, or none. `screen` says that it is a screen and not a camera. */
  setCamera(camera: MediaStream | null, screen = false): void {
    stop(this.camera)
    this.camera = camera
    this.sending?.close()
    this.sending = null
    if (this.call.media === 'webrtc')
      this.peer?.setCamera(camera?.getVideoTracks()[0] ?? null, screen)
    else if (camera) this.startSending(camera, screen)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.link.close()
    this.sending?.close()
    this.screen?.close()
    this.sound?.close()
    this.peer?.close()
    if (this.voice) this.voice.srcObject = null
    stop(this.mic)
    stop(this.camera)
  }

  private startSending(camera: MediaStream, screen = false): void {
    const [track] = camera.getVideoTracks()
    if (!track) return
    this.sending = sendCamera(
      track,
      (frame) => this.link.send(frame),
      () => this.on.cameraFailed(),
      screen,
    )
  }

  private signal(raw: unknown): void {
    const message = raw as { type?: string; message?: unknown } & PeerStart
    if (message.type === 'keyframe') this.sending?.key()
    else if (message.type === 'peer') this.peer?.receive(message.message)
    else if (message.type === 'start' && !this.peer) this.connect(message)
  }

  private connect(start: PeerStart): void {
    const [mic] = this.mic.getAudioTracks()
    if (!mic) return this.on.soundFailed()
    this.peer = new Peer(start, mic, this.camera?.getVideoTracks()[0] ?? null, this.muted, {
      send: (message) => this.link.signal({ type: 'peer', message }),
      connected: () => this.link.signal({ type: 'connected' }),
      lost: () => this.link.signal({ type: 'lost' }),
      state: (state) => this.on.peer(state),
      track: (track) => {
        const stream = new MediaStream([track])
        if (track.kind === 'video') return this.on.video(stream)
        this.voice = new Audio()
        this.voice.srcObject = stream
        void this.voice.play().catch(() => undefined)
      },
    })
  }
}

export function stop(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) track.stop()
}
