import { create } from 'zustand'
import type { SpeechState } from '@shared/ipc'
import type { Attachment, Chat, Message } from '@/api/types'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { bridgeError, transcribe } from './ai'
import { isNoise } from './speech'

/** Voice messages as text: made on this computer when the speech model is here, else by the AI service. */

const SAMPLE_RATE = 16_000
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

/** The sound of a file as the speech model wants it: one channel, 16,000 samples per second. */
async function samplesOf(url: string): Promise<Float32Array> {
  // The player may have cached it without the header that lets a script read it.
  const response = await fetch(url, { cache: 'no-store' })
  if (!response.ok) throw new Error('Could not read this voice message. Try again.')
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE)
  const sound = await context.decodeAudioData(await response.arrayBuffer())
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

const clean = (text: string): string => (isNoise(text) ? '' : text.trim())

/**
 * What is said in a recording of the core; empty when nobody speaks. On this computer `heard` gets
 * the first words while the rest is still being worked on.
 */
export async function textOf(url: string, heard?: (sofar: string) => void): Promise<string> {
  let text: string
  if (hereReady()) {
    const samples = await samplesOf(url)
    text = await window
      .atrium!.transcribeHere(samples, (sofar) => clean(sofar) && heard?.(clean(sofar)))
      .catch((e: unknown) => {
        throw new Error(bridgeError(e, 'Could not turn this into text.'))
      })
  } else text = await transcribe(url)
  return clean(text)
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
  const { prefs, chats, soloKey } = useStore.getState()
  // A chat in a window of its own leaves it to the main window.
  if (soloKey || !prefs.voiceText || !hereReady()) return
  for (const a of waiting(message, chats[message.chat_id], Date.now())) {
    const key = jobKey(message, a)
    if (tried.has(key) || a.url.startsWith('blob:')) continue
    tried.add(key)
    void makeText(message, a, true)
  }
}
