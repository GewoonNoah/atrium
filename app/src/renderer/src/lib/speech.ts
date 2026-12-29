import type { VoiceLanguage } from '@/api/types'
import { FRAME_MS, holdMic } from './mic'
import { isWebVersion } from './web'

/** Hearing and speaking for hands-free (lib/handsfree.ts), without knowing what it is about. */

/** The name, and what speech models make of it. The core knows the same ones (parse.go). */
const NAME = String.raw`(?:(?:hé|hee|hey|he|hi|hoi|ok|oké|oke|okay)\P{L}+)?(?:a ?trium|att?rium|atrion|att?riom|att?reum|atriu|adrium|adrion|etrium|atrim|hatrium)(?!\p{L})[^\p{L}\p{N}]*`
const WAKE = new RegExp(`^\\P{L}*${NAME}`, 'iu')
/** Someone else was talking just before. */
const LATER = new RegExp(`^.*[.!?]\\s+${NAME}`, 'isu')

/** What follows the name of Atrium, or null when it was not called. */
export function afterName(text: string): string | null {
  for (const name of [WAKE, LATER]) if (name.test(text)) return text.replace(name, '').trim()
  return null
}

/** What speech models make of a door, a car or silence. They learned from films with subtitles. */
const CREDITS =
  /^\W*(?:(?:ondertite(?:ld|ling|ls)|subtitles?|transcri(?:bed|ption)|vertaald)\b|(?:thanks|thank you|bedankt|dank u) (?:for|voor) (?:watching|het kijken|listening|het luisteren)|tv gelderland)|amara\.org/iu
const SOUNDS = /muziek|music|applause|applaus|\p{P}|\s/giu

export const isNoise = (text: string): boolean =>
  CREDITS.test(text) || text.replace(SOUNDS, '') === ''

/**
 * Decides from loudness alone when someone starts and stops talking. It keeps learning how loud the
 * room is, so a fan or the wind is not taken for a voice.
 */
export class SpeechGate {
  private loudSince = 0
  private quietSince = 0
  private talking = false
  /** The softest moment of this second and of the one before. */
  private soft = Infinity
  private softBefore = Infinity
  private secondAt = 0

  constructor(
    private readonly start: number,
    private readonly wait: number,
    /** How long it has to be quiet, which can change with what was said. */
    public pause = 1200,
    private readonly longest = 60_000,
    /** How loud it is here when nobody talks. */
    public room = 0.006,
  ) {}

  /** How long it has been quiet after someone talked. */
  quiet(now: number): number {
    return this.talking && this.quietSince ? now - this.quietSince : 0
  }

  /**
   * Nobody talks for a second without a breath, so the softest moment is the room. Without this a
   * vacuum cleaner that starts halfway is a voice that never ends.
   */
  private learn(level: number, now: number): void {
    this.soft = Math.min(this.soft, level)
    if (!this.secondAt) this.secondAt = now
    if (now - this.secondAt < 1000) return
    this.room = Math.max(this.room, Math.min(this.soft, this.softBefore))
    this.softBefore = this.soft
    this.soft = Infinity
    this.secondAt = now
  }

  /** `level` is the root mean square of the sound, 0 to 1. */
  push(level: number, now: number): 'waiting' | 'talking' | 'done' | 'silence' {
    const limit = Math.max(0.012, this.room * 2.6)
    if (!this.talking) {
      this.room += (level - this.room) * (level < this.room ? 0.4 : 0.015)
      if (level < limit) this.loudSince = 0
      else if (!this.loudSince) this.loudSince = now
      else if (now - this.loudSince >= 140) {
        this.talking = true
        this.quietSince = 0
      }
      if (this.talking) return 'talking'
      return now - this.start > this.wait && !this.loudSince ? 'silence' : 'waiting'
    }
    this.learn(level, now)
    if (level > limit * 0.6) this.quietSince = 0
    else if (!this.quietSince) this.quietSince = now
    if (this.quietSince && now - this.quietSince >= this.pause) return 'done'
    return now - this.start > this.wait + this.longest ? 'done' : 'talking'
  }
}

export interface Said {
  /** 16,000 samples per second, without the silence before the first word. */
  samples: Float32Array
  /** Nothing was said after the last `onPause`, so what that one heard is all there is. */
  same: boolean
}

export interface Ear {
  /** The recording, or null after silence or a stop without words. */
  heard: Promise<Said | null>
  /** Ready talking: do not wait for the silence. */
  finish(): void
  cancel(): void
}

export interface Listening {
  /** How long to wait for the first word, in milliseconds. */
  wait: number
  onLevel?(level: number): void
  /** The microphone is open. That can take a second or two the first time. */
  onOpen?(): void
  /** Sound in this time does not count as talking: it is the tone of Atrium itself. */
  deaf?: number
  /** Also what was said since the last time. */
  before?: boolean
  /** Someone is quiet for a moment. Gives how much silence is enough after what was said. */
  onPause?(samples: Float32Array): Promise<number>
  /** How long that moment is, in milliseconds. */
  moment?: number
}

/** Kept from before the first word, which may have started softly. */
const LEAD_FRAMES = 1000 / FRAME_MS
const PAUSE_MS = 1200
const MOMENT_MS = 300
/** A long story is not worked out again at every breath. */
const STORY_FRAMES = 30_000 / FRAME_MS

/** What the last sentence learned about the room. Loud things that stopped may not make it deaf. */
let room = 0.006

function join(frames: Float32Array[]): Float32Array {
  const all = new Float32Array(frames.reduce((n, f) => n + f.length, 0))
  let at = 0
  for (const f of frames) {
    all.set(f, at)
    at += f.length
  }
  return all
}

/** Listens for one thing that someone says. Rejects when there is no microphone. */
export async function listen(options: Listening): Promise<Ear> {
  const { wait, onLevel, deaf = 0, onPause, moment = MOMENT_MS } = options
  const gate = new SpeechGate(0, wait, PAUSE_MS, undefined, room)
  const frames: Float32Array[] = []
  let now = 0
  let spoke = false
  let asked = false
  let asking = false
  /** Goes up when someone goes on talking, so an answer about the last pause is too late. */
  let pauses = 0
  let release: () => void = () => undefined
  let end: (keep: boolean) => void = () => undefined
  const heard = new Promise<Said | null>((resolve) => {
    end = (keep) => {
      end = () => undefined
      release()
      onLevel?.(0)
      room = Math.min(gate.room, 0.02)
      resolve(keep ? { samples: join(frames), same: asked } : null)
    }
  })

  const frame = (samples: Float32Array): void => {
    now += FRAME_MS
    frames.push(samples)
    if (!spoke && frames.length > LEAD_FRAMES) frames.shift()
    if (now <= deaf) return
    let sum = 0
    for (const v of samples) sum += v * v
    const level = Math.sqrt(sum / samples.length)
    onLevel?.(Math.min(1, level * 5))
    const state = gate.push(level, now)
    if (state === 'talking') spoke = true
    const quiet = gate.quiet(now)
    if (asked && quiet === 0) {
      asked = false
      pauses++
      gate.pause = PAUSE_MS
    }
    if (state === 'done') return end(true)
    if (state === 'silence') return end(false)
    if (!onPause || asked || asking || quiet < moment || frames.length > STORY_FRAMES) return
    asked = asking = true
    const mine = pauses
    void onPause(join(frames))
      .then((enough) => {
        if (mine === pauses) gate.pause = enough
      })
      // It is tried again with the whole sentence.
      .catch(() => undefined)
      .finally(() => (asking = false))
  }

  const mic = await holdMic({ frame, lost: () => end(spoke) })
  release = mic.release
  options.onOpen?.()
  if (options.before) mic.before.forEach(frame)
  return { heard, finish: () => end(spoke), cancel: () => end(false) }
}

/** Voices of the device itself. A browser also has ones that send the text, so your messages, to its maker. */
const ownVoices = (): SpeechSynthesisVoice[] =>
  'speechSynthesis' in window
    ? speechSynthesis.getVoices().filter((v) => !isWebVersion || v.localService)
    : []

export const voicesFor = (language: VoiceLanguage): SpeechSynthesisVoice[] =>
  ownVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(language))

const VOICES_MS = 1500

/** A browser reads its list of voices only when it is asked for the first time. */
async function voicesRead(): Promise<void> {
  if (!isWebVersion || speechSynthesis.getVoices().length > 0) return
  await new Promise<void>((done) => {
    setTimeout(done, VOICES_MS)
    speechSynthesis.addEventListener('voiceschanged', () => done(), { once: true })
  })
}

/** A phone only lets a page speak after it did so in a tap. Call this in one, before anything else. */
export function unlockVoice(): void {
  if (isWebVersion && 'speechSynthesis' in window)
    speechSynthesis.speak(new SpeechSynthesisUtterance(''))
}

/** The voice that sounds best, as far as its name tells. */
export function bestVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const good = (v: SpeechSynthesisVoice): number =>
    (/natural|neural|premium|enhanced|siri/i.test(v.name) ? 2 : 0) + (v.default ? 1 : 0)
  return [...voices].sort((a, b) => good(b) - good(a))[0]
}

/** Chromium stops in the middle of a long text, so it goes in parts of a few sentences. */
export function parts(text: string, size = 180): string[] {
  const out: string[] = []
  for (const s of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
    const last = out.length - 1
    if (last >= 0 && (out[last] ?? '').length + s.length < size) out[last] += s
    else out.push(s)
  }
  return out
}

/** Says a text; resolves when it is out, or when `going` says that nobody needs it any more. */
export async function speak(
  text: string,
  options: { language: VoiceLanguage; voice: string; rate: number; going: () => boolean },
): Promise<void> {
  if (!('speechSynthesis' in window)) return
  await voicesRead()
  if (!options.going()) return
  speechSynthesis.cancel()
  const voices = voicesFor(options.language)
  const voice =
    voices.find((v) => v.voiceURI === options.voice) ??
    bestVoice(voices) ??
    // Without a choice the browser takes one itself, which may not be of this device.
    (isWebVersion ? bestVoice(ownVoices()) : undefined)
  if (isWebVersion && !voice) return
  for (const part of parts(text)) {
    if (!options.going()) return
    await new Promise<void>((done) => {
      const say = new SpeechSynthesisUtterance(part)
      say.lang = options.language === 'nl' ? 'nl-NL' : 'en-US'
      if (voice) say.voice = voice
      say.rate = options.rate
      // A voice that was removed never says that it is ready.
      const limit = setTimeout(done, 4000 + (part.length * 120) / options.rate)
      say.onend = say.onerror = () => {
        clearTimeout(limit)
        done()
      }
      speechSynthesis.speak(say)
    })
  }
}

export const hush = (): void => {
  if ('speechSynthesis' in globalThis) speechSynthesis.cancel()
}

let context: AudioContext | null = null

/** Short tones: up is "your turn", down is "I stopped listening". */
export function tone(...notes: number[]): void {
  try {
    context ??= new AudioContext()
    void context.resume()
    const now = context.currentTime
    notes.forEach((hz, i) => {
      const at = now + i * 0.1
      const osc = context!.createOscillator()
      const gain = context!.createGain()
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(0.09, at + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0005, at + 0.19)
      osc.connect(gain).connect(context!.destination)
      osc.start(at)
      osc.stop(at + 0.2)
    })
  } catch {
    // No sound device: the panel shows the same.
  }
}
