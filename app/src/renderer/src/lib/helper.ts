import type { Gif, SecretName } from '@shared/ipc'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { useStore } from '@/store'
import { isLocalService } from './ask'
import { useHome } from './home'
import { isWebVersion } from './web'

/**
 * What needs the keys of the person: the AI service, speech as text and GIFs. The desktop app does
 * it itself. A browser asks the window of the app on a computer, so the keys never leave that one.
 */

/** What the window says about itself, on the question "can". */
export interface Can {
  ai: boolean
  giphy: boolean
  /** Speech as text, with the model on that computer or with the AI service. */
  speech: boolean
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
  if (isWebVersion) return (await can())?.[name === 'ai' ? 'ai' : 'giphy'] ?? false
  return (await window.atrium?.hasSecret(name)) ?? false
}

/** Null until it is known. */
function useAnswer<T>(ask: () => Promise<T>, none: T, enabled = true): T | null {
  const home = useHome((s) => s.window)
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
    // `ask` is the same question on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [home, enabled])
  return answer
}

const askHasAi = (): Promise<boolean> => hasKey('ai')

/**
 * Whether the AI service can be used: there is a key, or it is a model on the computer itself, which
 * needs none. Null until it is known.
 */
export function useHasAi(): boolean | null {
  const local = useStore((s) => isLocalService(s.prefs.aiUrl))
  const key = useAnswer(askHasAi, false)
  return (local && !!window.atrium) || key
}

/** True once speech can be turned into text for a click. */
export const useSpeech = (enabled: boolean): boolean =>
  useAnswer(
    async () => (isWebVersion ? ((await can())?.speech ?? false) : hasKey('ai')),
    false,
    enabled,
  ) ?? false

/** The address of the AI service that is used: in a browser that of the computer. */
export function useAiUrl(): string {
  const own = useStore((s) => s.prefs.aiUrl)
  return useAnswer(async () => (await can())?.ai_url ?? null, null) ?? own
}

export const hasSecret = hasKey

export const canSearchGifs = (): boolean => isWebVersion || !!window.atrium

export const searchGifs = (query: string): Promise<Gif[]> =>
  window.atrium ? window.atrium.searchGifs(query) : getClient().webWindow<Gif[]>('gifs', { query })

export async function downloadGif(id: string): Promise<Blob> {
  if (window.atrium) return new Blob([await window.atrium.downloadGif(id)])
  const { data } = await getClient().webWindow<{ data: string }>('gif', { id })
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))])
}
