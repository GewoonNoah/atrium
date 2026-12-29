import type { Gif, SecretName } from '@shared/ipc'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { ownAddress, ownHelper, ownReady, useClaude } from './aiProvider'
import { isLocalService } from './ask'
import { inCloud, useCloudKeys } from './cloudKeys'
import { useHome, type MailState } from './home'
import { isWebVersion } from './web'

/**
 * What needs the keys of the person: the AI service, speech as text and GIFs. With the chats in the
 * cloud, that has the keys and does it for every device (cloudKeys.ts). Else the desktop app does it
 * itself, and a browser asks the window of the app on a computer, so the keys never leave that one.
 */

/** What the window says about itself, on the question "can". */
export interface Can {
  ai: boolean
  giphy: boolean
  /** Speech as text, with the model on that computer or with the AI service. */
  speech: boolean
  /** The same for what is said to hands-free. Not there in an older Atrium. */
  hear?: boolean
  /** The address of the AI service. */
  ai_url: string
}

const KEEP_MS = 4000
let asked: { at: number; of: string; answer: Promise<Can | null> } | null = null

function can(): Promise<Can | null> {
  const of = useHome.getState().window
  if (!of) return Promise.resolve(null)
  if (!asked || asked.of !== of || Date.now() - asked.at > KEEP_MS)
    asked = {
      at: Date.now(),
      of,
      answer: getClient()
        .webWindow<Can>('can')
        .catch(() => null),
    }
  return asked.answer
}

async function hasKey(name: SecretName): Promise<boolean> {
  if (await inCloud(name)) return true
  if (isWebVersion) return (await can())?.[name === 'ai' ? 'ai' : 'giphy'] ?? false
  return (await window.atrium?.hasSecret(name)) ?? false
}

/** Null until it is known. */
function useAnswer<T>(ask: () => Promise<T>, none: T, enabled = true, about = ''): T | null {
  const home = useHome((s) => s.window)
  const cloud = useCloudKeys((s) => s.keys)
  const [answer, setAnswer] = useState<T | null>(null)
  useEffect(() => {
    if (!enabled) return
    let live = true
    ask().then(
      (value) => live && setAnswer(value),
      () => live && setAnswer(none),
    )
    return () => {
      live = false
    }
    // `ask` is the same question on every render, about the same settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home, cloud, enabled, about])
  return answer
}

/**
 * Whether there is AI help: a model on this computer or Claude Code was chosen and is ready, or the
 * service has a key, or needs none because it runs on the computer itself.
 */
export async function hasAi(): Promise<boolean> {
  const own = ownHelper()
  if (own) return ownReady(own)
  if (window.atrium && isLocalService(useStore.getState().prefs.aiUrl)) return true
  return hasKey('ai')
}

/** What the answers above and below depend on. */
function useAiChoice(): string {
  const chosen = useStore(({ prefs: p }) =>
    [p.aiProvider, p.aiUrl, p.aiLocalUrl, p.aiLocalModel, p.claudeFolder].join('\n'),
  )
  const signedIn = useClaude((s) => s.state?.signedIn)
  return `${chosen}\n${signedIn}`
}

/** Null until it is known. */
export const useHasAi = (): boolean | null => useAnswer(hasAi, false, true, useAiChoice())

/** True once speech can be turned into text for a click. */
export const useSpeech = (enabled: boolean): boolean =>
  useAnswer(
    async () => (await hasKey('ai')) || (isWebVersion && ((await can())?.speech ?? false)),
    false,
    enabled,
  ) ?? false

const FIND_MS = 5000

/** Right after the page opens it is still looking for the computer. */
function found(): Promise<void> {
  const looking = (mail: MailState): boolean => mail === 'looking'
  if (!looking(useHome.getState().mail)) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      stop()
      resolve()
    }
    const timer = setTimeout(done, FIND_MS)
    const stop = useHome.subscribe((s) => !looking(s.mail) && done())
  })
}

const GOOD_EAR_MS = 60_000
let goodEar: { of: string; at: number } | null = null

/** In a browser: whether a computer of the person can turn what is said to hands-free into text. */
export async function computerHears(): Promise<boolean> {
  if (!isWebVersion) return false
  await found()
  const of = useHome.getState().window
  if (!of) return false
  // Asked before every turn, so a good answer lasts a while.
  if (goodEar?.of === of && Date.now() - goodEar.at < GOOD_EAR_MS) return true
  const hears = (await can())?.hear ?? false
  goodEar = hears ? { of, at: Date.now() } : null
  return hears
}

/** Null until it is known. */
export const useComputerHears = (): boolean | null => useAnswer(computerHears, false)

/** Where the text goes: to the service, that of the cloud, or in a browser what the computer uses. */
export function useAiUrl(): string {
  const saved = useStore((s) => s.prefs.aiUrl)
  const about = useAiChoice()
  const used = useAnswer(
    async () => {
      if (ownHelper()) return null
      if (await inCloud('ai')) return useCloudKeys.getState().keys?.ai_url ?? null
      return (await can())?.ai_url ?? null
    },
    null,
    true,
    about,
  )
  return ownAddress() ?? used ?? saved
}

export const hasSecret = hasKey

export async function searchGifs(query: string): Promise<Gif[]> {
  if (await inCloud('giphy')) return getClient().gifs(query)
  if (window.atrium) return window.atrium.searchGifs(query)
  return getClient().webWindow<Gif[]>('gifs', { query, later: true })
}

/** The preview of a GIF that was found, as a data URL. */
export async function gifPreview(from: string): Promise<string> {
  const cloud = await inCloud('giphy')
  if (!cloud && window.atrium) return window.atrium.gifPreview(from)
  const { preview } = cloud
    ? await getClient().gifPreview(from)
    : await getClient().webWindow<{ preview: string }>('gif-preview', { from })
  return preview
}

export async function downloadGif(id: string, video: boolean): Promise<Blob> {
  const cloud = await inCloud('giphy')
  if (!cloud && window.atrium) return new Blob([await window.atrium.downloadGif(id, video)])
  const { data } = cloud
    ? await getClient().gif(id, video)
    : await getClient().webWindow<{ data: string }>('gif', { id, video })
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])
}
