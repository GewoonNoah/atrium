import type { MailWebSettings } from '@shared/ipc'

/** How web mailboxes behave on this computer. It depends on its memory, so it does not sync. */
const KEY = 'atrium.mail'

export const defaultMailWeb: MailWebSettings = { awake: 0, checkMinutes: 15 }

export const CHECK_MINUTES = [0, 5, 15, 60] as const

export function loadMailWeb(): MailWebSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<MailWebSettings>
    const awake = Number(raw.awake ?? defaultMailWeb.awake)
    return {
      awake: Number.isInteger(awake) && awake >= 0 && awake <= 10 ? awake : defaultMailWeb.awake,
      checkMinutes:
        CHECK_MINUTES.find((m) => m === raw.checkMinutes) ?? defaultMailWeb.checkMinutes,
    }
  } catch {
    return defaultMailWeb
  }
}

const ANSWERS = 'atrium.mail.answers'

/** Whether the AI service writes answers to new mail ahead, on this computer. Off until chosen. */
export function loadAnswersAhead(): boolean {
  try {
    return localStorage.getItem(ANSWERS) === 'on'
  } catch {
    return false
  }
}

export function saveAnswersAhead(on: boolean): void {
  try {
    localStorage.setItem(ANSWERS, on ? 'on' : 'off')
  } catch {
    // Storage may be unavailable; it then stays off.
  }
}

export function saveMailWeb(settings: MailWebSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings))
  } catch {
    // Storage may be unavailable; the value then lasts for this session only.
  }
}
