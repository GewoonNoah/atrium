import type { ClaudeState } from '@shared/ipc'
import { create } from 'zustand'
import { useStore } from '@/store'
import { isWebVersion } from './web'

/**
 * Who gives the AI help on this computer: a service with the key of the person (or the cloud), a
 * model on the computer or in its network, or the Claude Code that the person installed and signed
 * in to. Only a desktop app can reach the last two. A browser asks the app on the computer
 * (lib/helper.ts), which then uses what was chosen there.
 */
export const AI_PROVIDERS = ['service', 'local', 'claude'] as const
export type AiProvider = (typeof AI_PROVIDERS)[number]

export const CLAUDE_CHOICES = ['haiku', 'sonnet', 'opus'] as const
export type ClaudeChoice = (typeof CLAUDE_CHOICES)[number]

/** Where Claude Code sends a question. */
const CLAUDE_ADDRESS = 'https://api.anthropic.com'

/** What does the AI help instead of the service, or null when that does it. */
export function ownHelper(): 'local' | 'claude' | null {
  const { aiProvider } = useStore.getState().prefs
  if (isWebVersion || !window.atrium) return null
  return aiProvider === 'local' || aiProvider === 'claude' ? aiProvider : null
}

/** Where the text goes with that, to tell the person. */
export function ownAddress(): string | null {
  const own = ownHelper()
  if (!own) return null
  return own === 'claude' ? CLAUDE_ADDRESS : useStore.getState().prefs.aiLocalUrl
}

/** Null until it is known. */
export const useClaude = create<{ state: ClaudeState | null }>(() => ({ state: null }))

/** Looks whether Claude Code is here and signed in. `fresh` does not take an earlier answer. */
export async function lookForClaude(fresh = false): Promise<ClaudeState> {
  const { claudeFolder } = useStore.getState().prefs
  const state = await (window.atrium?.claudeState(fresh, claudeFolder) ??
    Promise.reject(new Error('no app')))
  // Another sign-in was chosen meanwhile.
  if (useStore.getState().prefs.claudeFolder !== claudeFolder) return lookForClaude()
  const now = useClaude.getState().state
  // The same answer stays the same object, so nothing asks again because of it.
  if (JSON.stringify(now) !== JSON.stringify(state)) useClaude.setState({ state })
  return state
}

/** Whether that is ready to answer. */
export async function ownReady(own: 'local' | 'claude'): Promise<boolean> {
  if (own === 'local') return useStore.getState().prefs.aiLocalModel !== ''
  return (await lookForClaude()).signedIn
}
