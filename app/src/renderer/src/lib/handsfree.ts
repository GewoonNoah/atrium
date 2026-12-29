import { create } from 'zustand'
import { getClient } from '@/api/session'
import type {
  Announcement,
  VoiceAnswer,
  VoiceAsk,
  VoiceJob,
  VoiceLanguage,
  VoicePlace,
  VoiceTurn,
} from '@/api/types'
import { useStore } from '@/store'
import { askAi } from './ai'
import { isLocked, useLock } from './appLock'
import { busyHere } from './front'
import { useHome } from './home'
import { voiceLanguage } from './i18n'
import { closeMic } from './mic'
import { notify } from './notify'
import { afterName, hush, listen, speak, tone, unlockVoice, type Ear, type Said } from './speech'
import {
  canHear,
  hereReady,
  NO_EAR,
  textOf,
  textOfSaid,
  warmComputer,
  warmSpeech,
} from './voiceText'
import { interruption, namePatience, patience } from './voiceTurn'
import { readNames } from './voiceNames'
import { isWebVersion } from './web'

/**
 * Hands-free in the window: it hears, sends what was said to the core and says the answer. What a
 * sentence means is decided in the core (core/internal/handsfree), for every device the same.
 *
 * In a browser that is the core of an always-on Atrium, such as the one in the cloud. A computer does
 * not do this for a browser: hands-free there also has mail, agents and the key of the phone. It does
 * lend its speech model and its AI, such as Claude Code, when the cloud has no key.
 */

/** Whether there is hands-free here. */
export const canTalk = (): boolean =>
  !isWebVersion || useStore.getState().health?.always_on === true

export const useCanTalk = (): boolean =>
  useStore((s) => !isWebVersion || s.health?.always_on === true)

/** Every tab has a conversation of its own. */
const CLIENT = isWebVersion ? `tab-${crypto.randomUUID().slice(0, 8)}` : 'window'

function place(): VoicePlace {
  if (!isWebVersion) return {}
  const { aiModel, transcribeModel } = useStore.getState().prefs
  return {
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ai_model: aiModel,
    transcribe_model: transcribeModel,
  }
}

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
  /** Listens again after the lock, without saying anything. */
  resume(): void
  /** The button and the key: start talking, or say that you are done. */
  talk(): void
  /** The same as saying it. */
  send(text: string, job?: string): void
  choose(patch: Partial<HandsChoices>): void
  /** After the core started: the language, the work that is going on, and turning on by itself. */
  connected(): Promise<void>
  refresh(): Promise<void>
  announced(news: Announcement): void
  /** The cloud has no key, and asks for the AI of the computer. */
  asked(ask: VoiceAsk): Promise<void>
  jobChanged(job: VoiceJob): void
  removeJob(id: string): void
}

const TURN_MS = 8000
const NAME_MS = 60_000
/** A service is asked a little later than the model here: what it hears twice is paid twice. */
const SERVICE_MOMENT_MS = 500
const KEPT_NEWS = 5
/** The tone for "your turn" is no word. */
const TONE_MS = 250
/** Longer than any answer that is read out. */
const STORY_MS = 600_000

/** What the window lends to a conversation, see features/voiceCommands.ts. */
export interface VoiceWindow {
  /** What it can do and what is open, for the next turn. */
  now(): Pick<VoiceTurn, 'commands' | 'chat' | 'mail'>
  /** Does what an answer asks of it. */
  act(answer: VoiceAnswer): void
}

let lent: VoiceWindow | null = null

export function lendWindow(to: VoiceWindow): void {
  lent = to
}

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
    let early: Promise<string> | null = null
    // The words are worked out while it is still quiet, so short ones need no wait.
    const onPause = async (samples: Float32Array): Promise<number> => {
      const now = (early = textOfSaid(samples, get().language))
      const text = await now
      if (quietly) return namePatience(text)
      if (text && going(mine)() && get().phase === 'listening') set({ you: text })
      return patience(text, get().ask)
    }
    warmSpeech()
    try {
      const mic = await listen({
        wait,
        deaf: quietly ? 0 : TONE_MS,
        before: quietly,
        onOpen() {
          if (quietly || run !== mine) return
          set({ phase: 'listening', you: '' })
          tone(660, 880)
        },
        onLevel: (level) => run === mine && set({ level }),
        // While it waits for its name, a service only gets whole sentences.
        onPause: hereReady() || !quietly ? onPause : undefined,
        moment: hereReady() ? undefined : SERVICE_MOMENT_MS,
      })
      if (!going(mine)()) {
        mic.cancel()
        return null
      }
      ear = mic
      said = await mic.heard
      if (ear === mic) ear = null
    } catch {
      set({
        problem: isWebVersion
          ? 'Atrium cannot use a microphone. Connect one, or allow it for this page in your browser.'
          : 'Atrium cannot use a microphone. Connect one, or allow it in your system.',
      })
      return ''
    }
    if (!going(mine)()) return null
    if (!said) return ''
    if (!quietly) {
      set({ phase: 'thinking' })
      tone(520)
    }
    try {
      const text = await (said.same && early ? early : textOfSaid(said.samples, get().language))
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

  /**
   * Says it. Gives what someone said through it, '' when they only want it to be quiet, and null
   * when it was heard to the end.
   */
  async function say(text: string, mine: number): Promise<string | null> {
    if (!text) return null
    const { language, choices, ask } = get()
    set({ phase: 'speaking', say: text })
    const over = overhear(text, ask, mine)
    await speak(text, {
      language,
      voice: choices.voice,
      rate: choices.rate,
      going: () => going(mine)() && !over.cut(),
    })
    return over.end()
  }

  /** Listens while Atrium talks. Only with the speech model: that costs nothing and stays here. */
  function overhear(
    spoken: string,
    ask: VoiceAnswer['ask'],
    mine: number,
  ): { cut(): boolean; end(): Promise<string | null> } {
    let wish: string | null = null
    let over = !hereReady()
    let own: Ear | null = null
    let checking: Promise<unknown> = Promise.resolve()

    const check = async (samples: Float32Array): Promise<number> => {
      const cut = interruption(await textOfSaid(samples, get().language), spoken, ask)
      if (!going(mine)() || (over && wish === null)) return 0
      if (cut !== null) {
        wish = cut
        set({ phase: 'listening', you: cut })
        hush()
      }
      return wish === null ? 700 : patience(wish, '')
    }

    const work = (async (): Promise<void> => {
      while (!over && wish === null && going(mine)()) {
        const mic = await listen({
          wait: STORY_MS,
          onLevel: (level) => run === mine && wish !== null && set({ level }),
          onPause: (samples) => {
            const now = check(samples)
            checking = now.catch(() => undefined)
            return now
          },
        })
        if (over || !going(mine)()) return mic.cancel()
        own = ear = mic
        const said = await mic.heard
        if (ear === mic) ear = null
        if (said && !said.same && (!over || wish !== null)) await check(said.samples)
      }
      // Without a microphone it only talks. The turn that follows tells about it.
    })().catch(() => undefined)

    return {
      cut: () => wish !== null,
      async end() {
        await checking
        if (wish === null) {
          over = true
          own?.cancel()
          return null
        }
        await work
        return wish
      },
    }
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
    // What goes wrong here is told when there is something to turn into text.
    void warmComputer().catch(() => undefined)
    void readNames()
    let { text, job } = first
    // Opening a microphone can take a moment.
    set({ ask: first.ask ?? '', phase: 'thinking' })
    if (first.say) text = (await say(first.say, mine)) || text
    let silences = 0
    while (going(mine)()) {
      if (text === undefined) {
        if (!hereReady() && !(await canHear())) {
          if (isWebVersion && going(mine)()) set({ problem: NO_EAR })
          break
        }
        const said = await hear(mine, TURN_MS)
        if (said === null) return
        if (!said) {
          if (get().problem) break
          // An open question is asked once more.
          if (get().ask && silences++ === 0) {
            text = (await say(get().say, mine)) || undefined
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
        answer = await getClient().voiceTurn({
          text,
          client: CLIENT,
          heard,
          job,
          helper: isWebVersion && useHome.getState().window !== null,
          ...place(),
          ...lent?.now(),
        })
      } catch (e) {
        const problem = e instanceof Error ? e.message : 'That did not work'
        if (going(mine)()) set({ problem, ask: '' })
        break
      }
      if (!going(mine)()) return
      text = job = undefined
      set({ ask: answer.ask })
      const off = answer.run === 'hands-off'
      if (!off) lent?.act(answer)
      const cut = await say(answer.say, mine)
      if (off && going(mine)()) return stop()
      if (cut) text = cut
      else if (answer.end && cut === null) break
    }
    if (going(mine)()) rest(mine)
  }

  /** Waits for news, for the name of Atrium, or for the button. */
  function rest(mine: number): void {
    void readNames()
    set({ phase: 'ready', level: 0 })
    if (news.length > 0) setTimeout(() => going(mine)() && tellNews(), 300)
    else if (get().choices.wake) void waitForName(mine)
  }

  function tellNews(): void {
    if (get().phase !== 'ready') return
    const next = news.shift()
    if (!next) return
    heard = next.id
    tone(523, 659, 784)
    set({ you: '' })
    setTimeout(() => void converse({ say: next.say, ask: next.ask }), 200)
  }

  async function waitForName(mine: number): Promise<void> {
    while (going(mine)() && get().phase === 'ready' && get().choices.wake && !get().problem) {
      const said = await hear(mine, NAME_MS, true)
      if (said === null || get().phase !== 'ready') return
      const wish = said ? afterName(said) : null
      if (wish === null) continue
      // Only the name: the tone says that it is your turn.
      void converse(wish ? { text: wish } : {})
      return
    }
  }

  function start(): void {
    if (get().on) return
    unlockVoice()
    set({ on: true, phase: 'ready', problem: '', say: '', you: '', ask: '' })
    void window.atrium?.setHandsfree?.(true).then((everywhere) => set({ everywhere }))
    stopTalkKey = window.atrium?.onTalk?.(() => get().talk())
  }

  function stop(): void {
    fresh()
    closeMic()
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
      else if (!canTalk())
        useStore
          .getState()
          .showToast('In the browser, hands-free works with your chats in the Cloud.')
      else if (!isLocked()) {
        start()
        void converse({ text: '' })
      }
    },

    resume() {
      start()
      rest(fresh())
    },

    talk() {
      if (!get().on) return get().toggle()
      if (get().phase === 'listening') return ear?.finish()
      if (get().phase === 'thinking') return
      set({ problem: '' })
      void converse({})
    },

    send(text, job) {
      if (isLocked() || !canTalk()) return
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
        const client = getClient()
        if (isWebVersion) {
          const health = useStore.getState().health ?? (await client.health())
          if (!health.always_on) return
        }
        const status = await client.setHandsfree({ app_lang: voiceLanguage, ...place() })
        set({ language: status.lang || voiceLanguage })
        await get().refresh()
      } catch {
        return // an older core
      }
      // A browser has no voice and no microphone for a page that nobody touched yet.
      if (isWebVersion || !get().choices.auto || get().on) return
      if (!isLocked()) return get().resume()
      // It would read messages aloud to whoever is there. So it waits for the passcode.
      const stopWaiting = useLock.subscribe((lock) => {
        if (lock.locked) return
        stopWaiting()
        if (!get().on) get().resume()
      })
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
      if (!busyHere()) notify({ title: 'T3 Code', body: item.say, chatId: item.chat_id ?? '' })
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

    async asked({ id, client, call, data }) {
      if (!isWebVersion || client !== CLIENT) return
      const api = getClient()
      let answer: { result?: { text: string }; error?: string }
      try {
        const text =
          call === 'ai'
            ? await askAi(data.instruction ?? '', data.text ?? '')
            : await textOf(api.mediaUrl(`/v1/media/${encodeURIComponent(data.media_id ?? '')}`))
        answer = { result: { text } }
      } catch (e) {
        answer = { error: (e instanceof Error && e.message) || 'That did not work' }
      }
      await api.answerVoice(id, answer).catch(() => undefined)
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
