import { REPO_URL } from '@shared/repo'
import { td } from '@/lib/i18n'
import type { UpdateState } from '@shared/ipc'

type Reason = Extract<UpdateState, { status: 'available' }>['reason']

/** Why a copy cannot update itself, and what to do instead. */
export const MANUAL_HINTS: Record<Reason, string> = {
  msi: 'This copy came from the .msi, so it cannot update itself. Download the new one and open it.',
  portable:
    'The portable version cannot update itself. Download the new one and use it instead of this one.',
  deb: 'The .deb package is installed by your system. Download the new package and open it.',
  location:
    'Atrium cannot replace itself where it is now. Download the new version and put it in a folder you can change, such as Applications.',
  development: 'This copy was not installed, so it cannot update itself.',
}

/** The line under "Updates" in Settings, About. */
export function updateText(state: UpdateState): string {
  switch (state.status) {
    case 'idle':
      return 'Atrium asks GitHub for new versions of itself.'
    case 'checking':
      return 'Checking for updates…'
    case 'current':
      return 'You have the newest version.'
    case 'downloading':
      return `Downloading version ${state.version}…`
    case 'ready':
      return `Version ${state.version} is ready. Restart to use it.`
    case 'installing':
      return `Installing version ${state.version}…`
    case 'available':
      return `Version ${state.version} is available. ${MANUAL_HINTS[state.reason]}`
    case 'error':
      return td(state.message)
  }
}

/** The page of a version on GitHub, with what changed in it. */
export function releaseUrl(version: string): string {
  return `${REPO_URL}/releases/tag/v${encodeURIComponent(version)}`
}

/** The version the small notice is about; null when there is nothing to act on. */
export function noticeVersion(state: UpdateState | null): string | null {
  return state?.status === 'ready' || state?.status === 'available' ? state.version : null
}
