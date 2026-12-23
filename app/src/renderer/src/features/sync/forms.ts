import { useEffect, useState } from 'react'
import { ApiError } from '@/api/client'
import { DEFAULT_SYNC_SERVER } from './server'

export const MIN_PASSWORD = 10

export function passwordProblem(password: string, again?: string): string | null {
  if ([...password].length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`
  if (again !== undefined && again !== password) return 'The two passwords are not the same.'
  return null
}

/** Words for what the core or the sync server answered. */
export function syncError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'offline':
        return 'Cannot reach the sync server. Check the address and your connection.'
      case 'insecure':
        return 'The address must start with https://. Plain http is only accepted for this computer (localhost).'
      case 'sync_signup_closed':
        return 'This server is not accepting new accounts.'
      case 'sync_invite_needed':
        return 'This server needs an invite code. Ask whoever runs it.'
      case 'sync_name_taken':
        return 'That account name is taken. Choose another one.'
      case 'sync_identity_needed':
        return 'That took too long. Confirm your email address again.'
      case 'sync_unauthorized':
        return 'Wrong account name or password.'
      case 'sync_rate_limited':
        return 'Too many attempts. Wait a minute and try again.'
      case 'sync_storage_full':
        return 'The sync server is out of room right now. Nothing was lost. Try again later.'
      default:
        return error.message
    }
  }
  return error instanceof Error && error.message ? error.message : 'That did not work. Try again.'
}

const SERVER_KEY = 'atrium.sync.server'

/**
 * The server address: what was used last, else the default. Remembered on this computer only,
 * and only when it is not the default, so a later version can move the default.
 */
export function useServerAddress(): [string, (value: string) => void] {
  const [value, setValue] = useState(() => localStorage.getItem(SERVER_KEY) ?? DEFAULT_SYNC_SERVER)
  useEffect(() => {
    try {
      if (value === DEFAULT_SYNC_SERVER) localStorage.removeItem(SERVER_KEY)
      else if (value) localStorage.setItem(SERVER_KEY, value)
    } catch {
      // The address is asked for again next time.
    }
  }, [value])
  return [value, setValue]
}

export interface StartOverNote {
  server: string
  user: string
  /** When the waiting time ends. */
  after: number
}

const OVER_KEY = 'atrium.sync.startover'

export function loadStartOver(): StartOverNote | null {
  try {
    const raw = JSON.parse(localStorage.getItem(OVER_KEY) ?? 'null') as StartOverNote | null
    return raw && typeof raw.after === 'number' ? raw : null
  } catch {
    return null
  }
}

export function saveStartOver(note: StartOverNote | null): void {
  try {
    if (note) localStorage.setItem(OVER_KEY, JSON.stringify(note))
    else localStorage.removeItem(OVER_KEY)
  } catch {
    // Without it the person asks again after the waiting time.
  }
}

/** A recovery key is 14 groups of 4 characters. */
export const KEY_GROUPS = 14

/** A recovery key while it is typed: capitals in groups of 4, with the caret where it was. */
export function groupKey(typed: string, caret: number): { text: string; caret: number } {
  const clean = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const before = clean(typed.slice(0, caret)).length
  return {
    text: (clean(typed).match(/.{1,4}/g) ?? []).join(' '),
    caret: before + Math.max(0, Math.floor((before - 1) / 4)),
  }
}
