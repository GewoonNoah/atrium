import type { VoiceLanguage } from '@/api/types'

/** Hearing and speaking for hands-free (lib/handsfree.ts), without knowing what it is about. */

const WAKE =
  /^\W*(?:(?:hé|hey|he|hi|hoi|ok|oké|okay)\W+)?(?:atrium|a trium|atrion|adrium)(?!\p{L})\W*/iu

/** What follows the name of Atrium, or null when it was not called. */
export function afterName(text: string): string | null {
  return WAKE.test(text) ? text.replace(WAKE, '').trim() : null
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
  private room = 0.006
  private loudSince = 0
  private quietSince = 0
  private talking = false

  constructor(
    private readonly start: number,
    private readonly wait: number,
    private readonly pause = 1200,
    private readonly longest = 60_000,
  ) {}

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
    if (level > limit * 0.6) this.quietSince = 0
    else if (!this.quietSince) this.quietSince = now
    if (this.quietSince && now - this.quietSince >= this.pause) return 'done'
    return now - this.start > this.wait + this.longest ? 'done' : 'talking'
  }
}

export interface Said {
  audio: ArrayBuffer
  /** How long it was quiet before the first word, in milliseconds. */
  quiet: number
}

export interface Ear {
  /** The recording, or null after silence or a stop without words. */
  heard: Promise<Said | null>
  /** Ready talking: do not wait for the silence. */
  finish(): void
  cancel(): void
}

/** Listens for one thing that someone says. Rejects when there is no microphone. */
export async function listen(wait: number, onLevel: (level: number) => void): Promise<Ear> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  })
  const audio = new AudioContext()
  const analyser = audio.createAnalyser()
  analyser.fftSize = 1024
  audio.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const recorder = new MediaRecorder(stream, {
    mimeType: 'audio/webm;codecs=opus',
    audioBitsPerSecond: 32_000,
  })
  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data)
  recorder.start()

  const start = performance.now()
  const gate = new SpeechGate(start, wait)
  let spoke = false
  let quiet = 0
  let end: (keep: boolean) => void = () => undefined
  const heard = new Promise<Said | null>((resolve) => {
    end = (keep) => {
      end = () => undefined
      clearInterval(timer)
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        void audio.close()
        onLevel(0)
        if (keep) void new Blob(chunks).arrayBuffer().then((audio) => resolve({ audio, quiet }))
        else resolve(null)
      }
      recorder.stop()
    }
  })
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const v of samples) sum += v * v
    const level = Math.sqrt(sum / samples.length)
    onLevel(Math.min(1, level * 5))
    const state = gate.push(level, performance.now())
    if (state === 'talking' && !spoke) {
      spoke = true
      quiet = performance.now() - start
    }
    if (state === 'done') end(true)
    if (state === 'silence') end(false)
  }, 50)
  // Headphones that are taken out or run empty.
  stream.getAudioTracks()[0]?.addEventListener('ended', () => end(spoke))
  return { heard, finish: () => end(spoke), cancel: () => end(false) }
}

export const voicesFor = (language: VoiceLanguage): SpeechSynthesisVoice[] =>
  'speechSynthesis' in window
    ? speechSynthesis
        .getVoices()
        .filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(language))
    : []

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
  speechSynthesis.cancel()
  const voices = voicesFor(options.language)
  const voice = voices.find((v) => v.voiceURI === options.voice) ?? bestVoice(voices)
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
