import { create } from 'zustand'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { Call } from '@/api/types'
import { td } from '@/lib/i18n'
import { newTxnId } from '@/lib/id'
import { openMic } from '@/lib/micChoice'
import { useStore } from '@/store'
import { watchQuestion } from './askedAgain'
import type { PeerState, Session, SessionHandlers } from './session'
import { pickScreen, type Choice } from './share'

/** This window, for the core: only it gets the sound of a call that it started or answered. */
export const CLIENT = newTxnId()

/** How long it still says why a call ended. */
const SHOW_END_MS = 4000

interface Mine {
  id: string
  muted: boolean
  /** The own camera, for the small picture of yourself. */
  camera: MediaStream | null
  /** The own screen, when that is shared. It goes over the line of the camera, so it is one of the two. */
  screen: MediaStream | null
  /** The camera was on before the screen, so it comes back after it. */
  cameraNext: boolean
  /** The camera opens, or somebody picks a screen. */
  cameraBusy: boolean
  /** The other person, when their picture does not come through the core. */
  video: MediaStream | null
  peer: PeerState | null
  canvas: HTMLCanvasElement
}

interface CallsState {
  /** Every call that rings or goes on, also in another window or app. */
  calls: Record<string, Call>
  mine: Mine | null
  /** Between a click and the call: the microphone opens. */
  starting: { chatId: string; name: string; video: boolean } | null
  /** The call that just ended here. */
  over: Call | null
  /** The screens and windows to pick from, while somebody does. */
  choice: Choice | null
  load(): Promise<void>
  changed(call: Call): void
  start(chatId: string, video: boolean): Promise<void>
  answer(id: string, video: boolean): Promise<void>
  /** Declines a call that rings here. */
  decline(id: string): Promise<void>
  hangUp(): void
  setMuted(muted: boolean): void
  setCamera(on: boolean): Promise<void>
  setScreen(on: boolean): Promise<void>
  dismissOver(): void
}

let session: Session | null = null
/** Only needed once there is a call, so the window opens without it. */
const media = () => import('./session')
const canEncode = async (): Promise<boolean> => (await media()).canEncode()
const stop = (stream: MediaStream | null): void => stream?.getTracks().forEach((t) => t.stop())
/** Counts attempts, so one that was given up while the microphone opened does not go on. */
let attempt = 0
let hideOver: ReturnType<typeof setTimeout> | undefined
/** Calls that ended, for when that is known here before the answer of the core is. */
const ended = new Map<string, Call>()

const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
const VIDEO = {
  width: { ideal: 640 },
  height: { ideal: 480 },
  frameRate: { ideal: 24, max: 30 },
  facingMode: 'user',
}

function toast(text: string): void {
  useStore.getState().showToast(text, { tone: 'error' })
}

function micProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Atrium cannot use your microphone. Allow microphone access in your system settings, then try again.'
  if (name === 'NotFoundError') return 'No microphone found. Connect one and try again.'
  return 'Your microphone does not work. Is another app using it?'
}

/** A call goes on without the camera, so this only says what is wrong. */
function cameraProblem(error: unknown): void {
  const name = error instanceof DOMException ? error.name : ''
  toast(
    name === 'NotAllowedError' || name === 'SecurityError'
      ? 'Atrium cannot use your camera. Allow camera access in your system settings.'
      : name === 'NotFoundError'
        ? 'No camera found'
        : 'Your camera does not work. Is another app using it?',
  )
}

async function openCamera(): Promise<MediaStream | null> {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: VIDEO })
  } catch (error) {
    cameraProblem(error)
    return null
  }
}

/**
 * The microphone, and the camera for a video call. Both at once, so a browser asks one question and
 * not two. Rejects without a microphone; when only that opens, the camera was the problem.
 */
async function openDevices(
  video: boolean,
  wanted: () => boolean,
): Promise<{ mic: MediaStream; cam: MediaStream | null }> {
  if (!video) return { mic: await openMic(AUDIO), cam: null }
  try {
    const both = await openMic(AUDIO, VIDEO)
    // Apart, because the camera goes off and on during a call.
    return {
      mic: new MediaStream(both.getAudioTracks()),
      cam: new MediaStream(both.getVideoTracks()),
    }
  } catch (error) {
    if (!wanted()) throw error
    const mic = await openMic(AUDIO)
    if (wanted()) cameraProblem(error)
    return { mic, cam: null }
  }
}

const problem = (error: unknown, fallback: string): string =>
  error instanceof ApiError ? td(error.message) : fallback

export const useCalls = create<CallsState>()((set, get) => {
  const handlers: SessionHandlers = {
    peer: (peer) => patch({ peer }),
    video: (stream) => patch({ video: stream }),
    cameraFailed: () => {
      if (get().mine?.screen) {
        void get().setScreen(false)
        return toast('Your screen could not be shared')
      }
      void get().setCamera(false)
      toast('Your camera could not be sent')
    },
    soundFailed: () => {
      toast('Your microphone does not work. Is another app using it?')
      get().hangUp()
    },
  }

  /** Opens the microphone, and the camera for a video call, and only then calls or answers. */
  async function begin(video: boolean, connect: () => Promise<Call>, failed: string) {
    attempt += 1
    const mine = attempt
    let mic: MediaStream
    let cam: MediaStream | null
    let askedAgain: () => Promise<boolean>
    let Media: Awaited<ReturnType<typeof media>>
    try {
      Media = await media()
      askedAgain = watchQuestion(video)
      ;({ mic, cam } = await openDevices(video, () => mine === attempt))
    } catch (error) {
      if (mine !== attempt) return
      set({ starting: null })
      toast(micProblem(error))
      return
    }
    const giveUp = (): void => {
      stop(mic)
      stop(cam)
    }
    if (mine !== attempt) return giveUp()
    // Without a camera there is a more important thing to say.
    if (!video || cam)
      void askedAgain().then((again) => {
        if (again)
          useStore
            .getState()
            .showToast(
              'Your browser asks for this again for every call. Always allow the microphone and camera in its settings for this website, and it stops asking.',
            )
      })
    let call: Call
    try {
      call = await connect()
    } catch (error) {
      giveUp()
      if (mine === attempt) set({ starting: null })
      toast(problem(error, failed))
      return
    }
    if (mine !== attempt) {
      giveUp()
      void getClient()
        .hangUpCall(call.id, CLIENT)
        .catch(() => undefined)
      return
    }
    open(
      new Media.Session(getClient(), call, CLIENT, mic, cam, handlers),
      ended.get(call.id) ?? call,
      cam,
      video,
    )
  }

  function open(made: Session, call: Call, cam: MediaStream | null, video: boolean): void {
    clearTimeout(hideOver)
    session = made

    set((s) => ({
      starting: null,
      over: null,
      // What the core said since then is newer than its answer.
      calls: { ...s.calls, [call.id]: s.calls[call.id]?.client ? s.calls[call.id]! : call },
      mine: {
        id: call.id,
        muted: false,
        camera: cam,
        screen: null,
        cameraNext: false,
        cameraBusy: false,
        video: null,
        peer: null,
        canvas: made.canvas,
      },
    }))
    if (call.state === 'ended') return finish(call)
    // The other side thinks that a video call has two pictures.
    if (call.video !== !!cam && (video || call.video))
      void getClient()
        .setCall(call.id, CLIENT, { camera: !!cam })
        .catch(() => undefined)
  }

  function patch(change: Partial<Mine>): void {
    set((s) => (s.mine ? { mine: { ...s.mine, ...change } } : {}))
  }

  /** Closes the call in this window and says for a moment how it ended. */
  function finish(call: Call): void {
    get().choice?.pick(null)
    session?.close()
    session = null
    clearTimeout(hideOver)
    hideOver = setTimeout(() => set({ over: null }), SHOW_END_MS)
    set((s) => {
      const { [call.id]: _gone, ...calls } = s.calls
      return { mine: null, over: call, calls }
    })
  }

  return {
    calls: {},
    mine: null,
    starting: null,
    over: null,
    choice: null,

    async load() {
      let list: Call[]
      try {
        list = await getClient().calls()
      } catch {
        return // An older Atrium on another computer does not know calls.
      }
      const { mine, calls } = get()
      const last = mine && calls[mine.id]
      set({ calls: Object.fromEntries(list.map((c) => [c.id, c])) })
      if (last && !list.some((c) => c.id === last.id))
        finish({ ...last, state: 'ended', reason: 'lost' })
    },

    changed(call) {
      if (call.state !== 'ended') {
        if (!ended.has(call.id)) set((s) => ({ calls: { ...s.calls, [call.id]: call } }))
        return
      }
      ended.set(call.id, call)
      for (const id of [...ended.keys()].slice(0, -20)) ended.delete(id)
      if (get().mine?.id === call.id) return finish(call)
      set((s) => {
        const { [call.id]: _gone, ...calls } = s.calls
        return { calls }
      })
    },

    async start(chatId, video) {
      if (get().mine || get().starting) return toast('Hang up the other call first')
      const chat = useStore.getState().chats[chatId]
      if (!chat) return
      clearTimeout(hideOver)
      set({ starting: { chatId, name: chat.title, video }, over: null })
      if (video && chat.network === 'whatsapp' && !(await canEncode())) {
        set({ starting: null })
        return toast('This browser cannot make video calls on this network')
      }
      if (!get().starting) return // given up meanwhile
      await begin(
        video,
        () => getClient().startCall(chatId, CLIENT, video),
        'The call could not be placed',
      )
    },

    async answer(id, video) {
      const call = get().calls[id]
      if (!call || get().starting) return
      if (get().mine) get().hangUp()
      clearTimeout(hideOver)
      set({ starting: { chatId: call.chat_id ?? '', name: call.name, video }, over: null })
      const sends = video && (call.media === 'webrtc' || (await canEncode()))
      if (!get().starting) return
      await begin(sends, () => getClient().answerCall(id, CLIENT), 'The call could not be answered')
    },

    async decline(id) {
      const before = get().calls[id]
      set((s) => {
        const { [id]: _gone, ...calls } = s.calls
        return { calls }
      })
      try {
        await getClient().hangUpCall(id, CLIENT)
      } catch (error) {
        // Over or answered elsewhere is what was wanted; else it still rings.
        if (error instanceof ApiError && [404, 409, 410].includes(error.status)) return
        if (before && !ended.has(id)) set((s) => ({ calls: { ...s.calls, [id]: before } }))
      }
    },

    hangUp() {
      attempt += 1
      set({ starting: null })
      const { mine, calls } = get()
      if (!mine) return
      const call = calls[mine.id]
      void getClient()
        .hangUpCall(mine.id, CLIENT)
        .catch(() => undefined)
      if (!call) return
      const over: Call = { ...call, state: 'ended', reason: 'hangup' }
      ended.set(call.id, over)
      finish(over)
    },

    setMuted(muted) {
      const { mine } = get()
      if (!mine) return
      session?.setMuted(muted)
      patch({ muted })
      void getClient()
        .setCall(mine.id, CLIENT, { muted })
        .catch(() => undefined)
    },

    async setCamera(on) {
      const { mine, calls } = get()
      if (!mine || mine.cameraBusy) return
      if (!on) {
        session?.setCamera(null)
        patch({ camera: null })
        void getClient()
          .setCall(mine.id, CLIENT, { camera: false })
          .catch(() => undefined)
        return
      }
      if (calls[mine.id]?.media === 'frames' && !(await canEncode()))
        return toast('This browser cannot make video calls on this network')
      patch({ cameraBusy: true })
      const cam = await openCamera()
      if (get().mine?.id !== mine.id) return stop(cam)
      if (!cam) return patch({ cameraBusy: false })
      const shared = !!get().mine?.screen
      patch({ cameraBusy: false, camera: cam, screen: null })
      session?.setCamera(cam)
      try {
        await getClient().setCall(mine.id, CLIENT, {
          camera: true,
          ...(shared && { screen: false }),
        })
      } catch {
        if (get().mine?.camera !== cam) return
        session?.setCamera(null)
        patch({ camera: null })
        toast('Your camera could not be turned on in this call')
      }
    },

    async setScreen(on) {
      const { mine, calls } = get()
      if (!mine || on === !!mine.screen) return
      if (!on) {
        // It stops at once, and only then the camera opens again.
        session?.setCamera(null)
        patch({ screen: null, cameraBusy: true })
        const cam = mine.cameraNext ? await openCamera() : null
        if (get().mine?.id !== mine.id) return stop(cam)
        patch({ camera: cam, cameraBusy: false })
        if (cam) session?.setCamera(cam)
        void getClient()
          .setCall(mine.id, CLIENT, { camera: !!cam, screen: false })
          .catch(() => undefined)
        return
      }
      if (mine.cameraBusy) return
      patch({ cameraBusy: true })
      // First the question: a browser only takes it right after a click.
      const screen = await pickScreen((choice) => set({ choice })).catch((error: unknown) => {
        console.error('A screen could not be shared', error)
        toast(
          'Your screen could not be shared. Allow screen recording for Atrium in your system settings, then try again.',
        )
        return null
      })
      const [track] = screen?.getVideoTracks() ?? []
      if (get().mine?.id !== mine.id) return stop(screen)
      if (!screen || !track) return patch({ cameraBusy: false })
      if (calls[mine.id]?.media === 'frames' && !(await canEncode())) {
        stop(screen)
        patch({ cameraBusy: false })
        return toast('This browser cannot share a screen on this network')
      }
      if (get().mine?.id !== mine.id) return stop(screen)
      // The button of the system or the browser to stop, or a window that closes.
      track.addEventListener('ended', () => {
        if (get().mine?.screen === screen) void get().setScreen(false)
      })
      patch({ screen, cameraNext: !!mine.camera, camera: null, cameraBusy: false })
      session?.setCamera(screen, true)
      try {
        await getClient().setCall(mine.id, CLIENT, { camera: true, screen: true })
      } catch {
        if (get().mine?.screen !== screen) return
        void get().setScreen(false)
        toast('Your screen could not be shared in this call')
      }
    },

    dismissOver() {
      clearTimeout(hideOver)
      set({ over: null })
    },
  }
})

// Without this the other person hears silence until the core notices that nobody is there.
globalThis.addEventListener?.('pagehide', () => useCalls.getState().hangUp())
