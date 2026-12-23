import { create } from 'zustand'
import { getClient } from '@/api/session'
import type { Announcement, VoiceAnswer, VoiceJob, VoiceLanguage } from '@/api/types'
import { useStore } from '@/store'
import { voiceLanguage } from './i18n'
import { afterName, hush, listen, speak, tone, type Ear, type Said } from './speech'
import { textOfSaid, warmSpeech } from './voiceText'

/**
 * Hands-free in the window: it hears, sends what was said to the core and says the answer. What a
 * sentence means is decided in the core (core/internal/handsfree), for every device the same.
 */

export type Phase = 'off' | 'ready' | 'listening' | 'thinking' | 'speaking'

/** Choices for this computer. They are no Prefs, so an AI agent or sync cannot open a microphone. */
export interface HandsChoices {
  /** Turn on with Atrium. */
  auto: boolean
  /** Keep listening for the name of Atrium. */
  wake: boolean
  voice: string
  rate: number
}

const KEY = 'atrium.handsfree'

function loadChoices(): HandsChoices {
  const base: HandsChoices = { auto: false, wake: false, voice: '', rate: 1 }
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<HandsChoices>
    return {
      auto: raw.auto === true,
      wake: raw.wake === true,
      voice: typeof raw.voice === 'string' ? raw.voice : '',
      rate: typeof raw.rate === 'number' && raw.rate >= 0.5 && raw.rate <= 2 ? raw.rate : 1,
    }
  } catch {
    return base
  }
}

interface Hands {
  on: boolean
  phase: Phase
  you: string
  say: string
  ask: VoiceAnswer['ask']
  /** Why it cannot listen; typing still works. */
  problem: string
  /** How loud it is now, 0 to 1. */
  level: number
  /** The key to talk works in every app. */
  everywhere: boolean
  choices: HandsChoices
  language: VoiceLanguage
  jobs: VoiceJob[]

  toggle(): void
  /** The button and the key: start talking, or say that you are done. */
  talk(): void
  /** The same as saying it. */
  send(text: string, job?: string): void
  choose(patch: Partial<HandsChoices>): void
  /** After the core started: the language, the work that is going on, and turning on by itself. */
  connected(): Promise<void>
  refresh(): Promise<void>
  announced(news: Announcement): void
  jobChanged(job: VoiceJob): void
  removeJob(id: string): void
}

const TURN_MS = 8000
const NAME_MS = 60_000
const KEPT_NEWS = 5

/** Goes up when something else starts, so what was going on knows that it is over. */
let run = 0
let ear: Ear | null = null
let heard = 0
let news: Announcement[] = []
let stopTalkKey: (() => void) | undefined

export const useHands = create<Hands>()((set, get) => {
  const going = (mine: number) => (): boolean => run === mine && get().on

  function fresh(): number {
    run += 1
    ear?.cancel()
    ear = null
    hush()
    return run
  }

  /** Records and turns it into text. '' is silence; null is that something else started. */
  async function hear(mine: number, wait: number, quietly = false): Promise<string | null> {
    let said: Said | null
    warmSpeech()
    try {
      const mic = await listen(wait, (level) => run === mine && set({ level }))
      if (!going(mine)()) {
        mic.cancel()
        return null
      }
      ear = mic
      said = await mic.heard
      if (ear === mic) ear = null
    } catch {
      set({ problem: 'Atrium cannot use a microphone. Connect one, or allow it in your system.' })
      return ''
    }
    if (!going(mine)()) return null
    if (!said) return ''
    if (!quietly) {
      set({ phase: 'thinking' })
      tone(520)
    }
    try {
      const text = await textOfSaid(said, get().language)
      if (!going(mine)()) return null
      set({ problem: '' })
      return text
    } catch (e) {
      if (going(mine)())
        set({
          problem: e instanceof Error && e.message ? e.message : 'Could not turn this into text.',
        })
      return ''
    }
  }

  const say = async (text: string, mine: number): Promise<void> => {
    const { language, choices } = get()
    set({ phase: 'speaking', say: text })
    await speak(text, { language, voice: choices.voice, rate: choices.rate, going: going(mine) })
  }

  /** Say, listen, ask the core, and again, until it is over or it stays silent. */
  async function converse(first: {
    text?: string
    say?: string
    job?: string
    ask?: VoiceAnswer['ask']
  }): Promise<void> {
    const mine = fresh()
    warmSpeech()
    let { text, job } = first
    set({ ask: first.ask ?? '' })
    if (first.say) await say(first.say, mine)
    let silences = 0
    while (going(mine)()) {
      if (text === undefined) {
        if (!window.atrium?.aiHear) break
        set({ phase: 'listening', you: '' })
        tone(660, 880)
        const said = await hear(mine, TURN_MS)
        if (said === null) return
        if (!said) {
          if (get().problem) break
          // An open question is asked once more.
          if (get().ask && silences++ === 0) {
            await say(get().say, mine)
            continue
          }
          break
        }
        silences = 0
        text = said
      }
      set({ phase: 'thinking', you: text })
      let answer: VoiceAnswer
      try {
        answer = await getClient().voiceTurn({ text, client: 'window', heard, job })
      } catch (e) {
        const problem = e instanceof Error ? e.message : 'That did not work'
        if (going(mine)()) set({ problem, ask: '' })
        break
      }
      if (!going(mine)()) return
      text = job = undefined
      set({ ask: answer.ask })
      await say(answer.say, mine)
      if (answer.end) break
    }
    if (going(mine)()) rest(mine)
  }

  /** Waits for news, for the name of Atrium, or for the button. */
  function rest(mine: number): void {
    set({ phase: 'ready', level: 0 })
    if (news.length > 0) setTimeout(() => going(mine)() && tellNews(), 500)
    else if (get().choices.wake) void waitForName(mine)
  }

  function tellNews(): void {
    if (get().phase !== 'ready') return
    const next = news.shift()
    if (!next) return
    heard = next.id
    tone(523, 659, 784)
    set({ you: '' })
    setTimeout(() => void converse({ say: next.say, ask: next.ask }), 350)
  }

  async function waitForName(mine: number): Promise<void> {
    while (going(mine)() && get().phase === 'ready' && get().choices.wake && !get().problem) {
      const said = await hear(mine, NAME_MS, true)
      if (said === null || get().phase !== 'ready') return
      const wish = said ? afterName(said) : null
      if (wish === null) continue
      void converse(wish ? { text: wish } : { say: get().language === 'nl' ? 'Ja?' : 'Yes?' })
      return
    }
  }

  function start(): void {
    if (get().on) return
    set({ on: true, phase: 'ready', problem: '', say: '', you: '', ask: '' })
    void window.atrium?.setHandsfree?.(true).then((everywhere) => set({ everywhere }))
    stopTalkKey = window.atrium?.onTalk?.(() => get().talk())
  }

  function stop(): void {
    fresh()
    news = []
    stopTalkKey?.()
    void window.atrium?.setHandsfree?.(false)
    set({ on: false, phase: 'off', level: 0, ask: '', problem: '', everywhere: false })
  }

  return {
    on: false,
    phase: 'off',
    you: '',
    say: '',
    ask: '',
    problem: '',
    level: 0,
    everywhere: false,
    choices: loadChoices(),
    language: voiceLanguage,
    jobs: [],

    toggle() {
      if (get().on) stop()
      else {
        start()
        void converse({ text: '' })
      }
    },

    talk() {
      if (!get().on) return get().toggle()
      if (get().phase === 'listening') return ear?.finish()
      if (get().phase === 'thinking') return
      set({ problem: '' })
      void converse({})
    },

    send(text, job) {
      start()
      set({ problem: '' })
      void converse({ text, job })
    },

    choose(patch) {
      const choices = { ...get().choices, ...patch }
      set({ choices })
      try {
        localStorage.setItem(KEY, JSON.stringify(choices))
      } catch {
        // Lasts for this session only.
      }
      if ('wake' in patch && get().phase === 'ready') rest(fresh())
    },

    async connected() {
      try {
        // The voice speaks the language of the app, unless the person chose another one.
        const status = await getClient().setHandsfree({ app_lang: voiceLanguage })
        set({ language: status.lang || voiceLanguage })
        await get().refresh()
      } catch {
        return // an older core
      }
      if (!get().choices.auto || get().on) return
      start()
      rest(fresh())
    },

    async refresh() {
      const { jobs } = await getClient().voiceJobs()
      set({ jobs })
    },

    announced(item) {
      if (get().on) {
        news = [...news, item].slice(-KEPT_NEWS)
        tellNews()
        return
      }
      // Without hands-free the answer of an agent is still worth a word.
      if (item.kind !== 'agent') return
      if (!document.hasFocus())
        window.atrium?.notify({ title: 'T3 Code', body: item.say, chatId: item.chat_id ?? '' })
      useStore.getState().showToast(item.say, {
        action: {
          label: 'Listen',
          run: () => {
            start()
            news = [item]
            tellNews()
          },
        },
      })
    },

    jobChanged(job) {
      set((s) => ({
        jobs: [job, ...s.jobs.filter((j) => j.id !== job.id)].sort(
          (a, b) => b.created_at - a.created_at,
        ),
      }))
    },

    removeJob(id) {
      set((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }))
      void getClient()
        .removeVoiceJob(id)
        .catch(() => undefined)
    },
  }
})
