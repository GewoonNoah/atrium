import { create } from 'zustand'
import { base64 } from '@shared/office/zip'
import type { SpeechState } from '@shared/ipc'
import type { Attachment, Chat, Message, VoiceLanguage } from '@/api/types'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { bridgeError, transcribe } from './ai'
import { inCloud } from './cloudKeys'
import { computerHears } from './helper'
import { SAMPLE_RATE } from './mic'
import { isWebVersion } from './web'
import { leads } from './page'
import { isNoise } from './speech'
import { isNameList, namesForService, namesHere } from './voiceNames'

/**
 * Speech as text, for voice messages and hands-free: made on this computer when the speech model is
 * here, else by the AI service.
 */

/** Older voice messages wait for a click, so a history that comes in keeps nobody's computer busy. */
const RECENT_MS = 7 * 24 * 60 * 60 * 1000

export type Job =
  /** `text` is what was heard up to now. One that is `queued` can still go first. */
  | { state: 'busy'; queued?: boolean; text?: string }
  | { state: 'done'; text: string }
  | { state: 'error'; error: string }

interface VoiceText {
  model: SpeechState
  /** What is being turned into text, or went wrong, by `jobKey`. */
  jobs: Record<string, Job>
}

export const useVoiceText = create<VoiceText>(() => ({ model: { status: 'none' }, jobs: {} }))

/** Follows the speech model of the desktop app. */
export function watchSpeech(): void {
  const bridge = window.atrium
  if (typeof bridge?.onSpeechState !== 'function') return
  let pushed = false
  bridge.onSpeechState((model) => {
    pushed = true
    useVoiceText.setState({ model })
  })
  // An answer that was asked before a newer push must not overwrite it.
  void bridge.getSpeechState().then((model) => !pushed && useVoiceText.setState({ model }))
}

export const hereReady = (): boolean => useVoiceText.getState().model.status === 'ready'

export const jobKey = (message: Message, a: Attachment): string => `${message.id} ${a.id}`

/** The text to show for a message in a list: its own, or what is said in it. */
export const wordsOf = (message: Message): string =>
  message.text || message.attachments.find((a) => a.transcript)?.transcript || ''

async function soundOf(url: string): Promise<ArrayBuffer> {
  // The player may have cached it without the header that lets a script read it.
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not read this voice message. Try again.')
  return response.arrayBuffer()
}

/** The sound of a file as the speech model wants it: one channel, 16,000 samples per second. */
async function samplesOf(file: ArrayBuffer): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  const sound = await context.decodeAudioData(file)
  const mono = sound.getChannelData(0).slice()
  for (let c = 1; c < sound.numberOfChannels; c++) {
    const channel = sound.getChannelData(c)
    for (let i = 0; i < mono.length; i++) mono[i]! += channel[i]!
  }
  if (sound.numberOfChannels > 1) {
    for (let i = 0; i < mono.length; i++) mono[i]! /= sound.numberOfChannels
  }
  return mono
}

/** A sound file for the AI service. */
export function wavOf(samples: Float32Array): ArrayBuffer {
  const size = samples.length * 2
  const file = new DataView(new ArrayBuffer(44 + size))
  const put = (at: number, text: string): void =>
    [...text].forEach((c, i) => file.setUint8(at + i, c.charCodeAt(0)))
  put(0, 'RIFF')
  file.setUint32(4, 36 + size, true)
  put(8, 'WAVEfmt ')
  file.setUint32(16, 16, true)
  file.setUint16(20, 1, true)
  file.setUint16(22, 1, true)
  file.setUint32(24, SAMPLE_RATE, true)
  file.setUint32(28, SAMPLE_RATE * 2, true)
  file.setUint16(32, 2, true)
  file.setUint16(34, 16, true)
  put(36, 'data')
  file.setUint32(40, size, true)
  samples.forEach((v, i) => file.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32_767, true))
  return file.buffer
}

/** The samples in a file of wavOf. */
export function samplesOfWav(file: ArrayBuffer): Float32Array {
  const sound = new DataView(file, Math.min(44, file.byteLength))
  return Float32Array.from(
    { length: sound.byteLength >> 1 },
    (_, i) => sound.getInt16(i * 2, true) / 32_768,
  )
}

export const NO_EAR =
  'Atrium cannot hear you here. Open Atrium on your computer, with the speech model, or save an AI key in the Cloud. You can also type.'

const clean = (text: string): string => (isNoise(text) ? '' : text.trim())

const transcribeHere = (
  samples: Float32Array,
  heard?: (sofar: string) => void,
  latin = false,
  names: string[] = [],
): Promise<string> =>
  window.atrium!.transcribeHere(samples, heard, latin, names).catch((e: unknown) => {
    throw new Error(bridgeError(e, 'Could not turn this into text.'))
  })

/** Loads the speech model before someone talks, so the answer comes sooner. */
export function warmSpeech(): void {
  // What goes wrong here is told when there is something to turn into text.
  if (hereReady()) void window.atrium!.transcribeHere(new Float32Array(0)).catch(() => undefined)
}

/**
 * Hands-free: whether something can turn what you say into text. In a browser that is the cloud, with
 * your key, or else your computer.
 */
export const canHear = async (): Promise<boolean> =>
  isWebVersion ? (await inCloud('ai')) || computerHears() : !!window.atrium?.aiHear

/** In a browser: lets the computer load its speech model before someone talks. */
export async function warmComputer(): Promise<void> {
  if (!isWebVersion || (await inCloud('ai')) || !(await computerHears())) return
  await getClient().webWindow('hear', {})
}

/** Hands-free: what was just said; empty when it was no speech. */
export async function textOfSaid(samples: Float32Array, language: VoiceLanguage): Promise<string> {
  if (hereReady()) {
    // Hands-free knows Dutch and English, whatever language the model takes one short word for.
    return clean(await transcribeHere(samples, undefined, true, namesHere()))
  }
  const { aiUrl, transcribeModel } = useStore.getState().prefs
  const names = namesForService()
  const words = (text: string): string => (isNameList(text, names) ? '' : clean(text))
  if (await inCloud('ai')) {
    const audio = base64(new Uint8Array(wavOf(samples)))
    return words(
      (await getClient().aiHear({ model: transcribeModel, language, audio, names })).text,
    )
  }
  if (isWebVersion) {
    // The computer knows the names itself.
    const audio = base64(new Uint8Array(wavOf(samples)))
    return clean((await getClient().webWindow<{ text: string }>('hear', { language, audio })).text)
  }
  if (!window.atrium) throw new Error(NO_EAR)
  const text = await window.atrium
    .aiHear({ baseUrl: aiUrl, model: transcribeModel, audio: wavOf(samples), language, names })
    .catch((e: unknown) => {
      throw new Error(bridgeError(e, 'Could not turn this into text.'))
    })
  return words(text)
}

/**
 * What is said in a recording of the core; empty when nobody speaks. On this computer `heard` gets
 * the first words while the rest is still being worked on.
 */
export async function textOf(url: string, heard?: (sofar: string) => void): Promise<string> {
  if (!hereReady()) return clean(await transcribe(url))
  const samples = await samplesOf(await soundOf(url))
  return clean(await transcribeHere(samples, (sofar) => clean(sofar) && heard?.(clean(sofar))))
}

/** One at a time, so ten new voice messages do not hold ten recordings in memory. */
const queue: { message: Message; a: Attachment; quiet: boolean }[] = []
let working: Promise<void> | null = null

const setJob = (key: string, job: Job | null): void =>
  useVoiceText.setState(({ jobs: { [key]: _, ...rest } }) => ({
    jobs: job ? { ...rest, [key]: job } : rest,
  }))

/** Turns a voice message into text and keeps it with the message. One you ask for goes first. */
export function makeText(message: Message, a: Attachment, quiet = false): Promise<void> {
  const key = jobKey(message, a)
  const at = queue.findIndex((q) => jobKey(q.message, q.a) === key)
  const busy = useVoiceText.getState().jobs[key]?.state === 'busy'
  if (working && busy && (quiet || at < 0)) return working
  if (at >= 0) queue.splice(at, 1)
  const firstQuiet = queue.findIndex((q) => q.quiet)
  queue.splice(quiet || firstQuiet < 0 ? queue.length : firstQuiet, 0, { message, a, quiet })
  setJob(key, { state: 'busy', queued: true })
  working ??= work().finally(() => (working = null))
  return working
}

async function work(): Promise<void> {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { message, a, quiet } = next
    const key = jobKey(message, a)
    setJob(key, { state: 'busy' })
    try {
      const client = getClient()
      const text = await textOf(client.mediaUrl(a.url), (sofar) =>
        setJob(key, { state: 'busy', text: sofar }),
      )
      await client.setTranscript(message.id, a.id, text)
      // The message itself comes as an event, a moment later.
      setJob(key, { state: 'done', text })
    } catch (e) {
      const error = e instanceof Error && e.message ? e.message : 'Could not turn this into text.'
      if (quiet) console.warn('Voice message:', error)
      setJob(key, quiet ? null : { state: 'error', error })
    }
  }
}

/**
 * What is said in a message, for an AI agent. Only with the model on this computer: the voice of
 * someone else never goes to a service without a click.
 */
export async function textForAgent(
  messageId: string,
): Promise<{ message_id: string; transcripts: { media_id: string; text: string }[] }> {
  if (!messageId) throw new Error('message_id is missing')
  const message = await getClient().message(messageId)
  const voices = message.attachments.filter((a) => a.voice)
  if (voices.length === 0) throw new Error('There is no voice message in this message')
  const transcripts = []
  for (const a of voices) {
    let text = a.transcript
    if (text === undefined) {
      if (a.state)
        throw new Error('This voice message is not here yet. Get it with fetch_file first')
      if (!hereReady())
        throw new Error(
          'The speech model is not on this computer. The user can add it in Atrium: Settings, AI and speech. With an AI service the user can click the voice message instead',
        )
      await makeText(message, a)
      const job = useVoiceText.getState().jobs[jobKey(message, a)]
      if (job?.state === 'error') throw new Error(job.error)
      text = job?.state === 'done' ? job.text : ''
    }
    transcripts.push({ media_id: a.id, text })
  }
  return { message_id: messageId, transcripts }
}

/** Tried by itself once: a recording that cannot be read must not be tried again on every event. */
const tried = new Set<string>()

/** The voice messages that get their text without a click. */
export function waiting(message: Message, chat: Chat | undefined, now: number): Attachment[] {
  if (message.deleted || now - message.timestamp > RECENT_MS) return []
  if (!chat || (chat.kind !== 'dm' && chat.kind !== 'group')) return []
  return message.attachments.filter((a) => a.voice && !a.state && a.transcript === undefined)
}

/**
 * Turns a new voice message into text by itself. Only with the model on this computer: the voice of
 * someone else never goes to a service without a click.
 */
export function autoText(message: Message): void {
  const { prefs, chats } = useStore.getState()
  // Every other page leaves it to the main one.
  if (!leads(useStore.getState()) || !prefs.voiceText || !hereReady()) return
  for (const a of waiting(message, chats[message.chat_id], Date.now())) {
    const key = jobKey(message, a)
    if (tried.has(key) || a.url.startsWith('blob:')) continue
    tried.add(key)
    void makeText(message, a, true)
  }
}
