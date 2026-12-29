import { getClient } from '@/api/session'
import type { VoiceAnswer } from '@/api/types'
import { ALL_INBOXES } from '@/lib/mail'
import { useHands, type VoiceWindow } from '@/lib/handsfree'
import { td } from '@/lib/i18n'
import { useStore, type AppState } from '@/store'
import { conversationByKey, conversationKeyOfChat, mailBeside } from '@/store/selectors'
import { appCommands, conversationCommands, hotkeyActions, type Command } from './commands'
import { mailBack } from './mail/keys'

/**
 * What can be done in the window by voice: the command bar, and what a hand does without thinking,
 * such as scrolling. The core matches the words (core/internal/handsfree/control.go) and answers
 * with an id from here. What asks for a yes by mouse is not in it: the core has its own question.
 */

const RATES = [0.85, 1, 1.2, 1.5]

/** A switch in the command bar; by voice you say which way. */
const TOGGLES = new Set(['mail', 'theme', 'quiet-off', 'focus', 'private-default', 'read-all'])

/** About the open chat. The rest of those commands the core does itself, for any chat. */
const ABOUT_CHAT = new Set([
  'find',
  'files',
  'details',
  'summary',
  'ask-chat',
  'mentions',
  'incognito',
  'low',
  'labels',
  'rename',
  'export-txt',
  't3',
  'merge',
  'window',
])

/** The part of the screen that someone reads: the largest one that can scroll. */
function reading(): HTMLElement | null {
  const size = (el: HTMLElement): number => el.clientWidth * el.clientHeight
  const dialog = document.querySelector('[role="dialog"]')
  return (
    [...(dialog ?? document).querySelectorAll<HTMLElement>('.scroll')]
      .filter((el) => el.scrollHeight > el.clientHeight + 8)
      .sort((a, b) => size(b) - size(a))[0] ?? null
  )
}

const scroll = (by: 1 | -1) => (): void => {
  const el = reading()
  el?.scrollBy({ top: by * el.clientHeight * 0.8, behavior: 'smooth' })
}

function close(s: AppState): void {
  if (s.view === 'mail' && !s.dialog && !s.lightbox && !s.paletteOpen && mailBack()) return
  if (!s.closeOverlays()) s.closeConversation()
}

function pace(by: 1 | -1): void {
  const { choices, choose } = useHands.getState()
  const at = RATES.findIndex((r) => r >= choices.rate)
  const next = RATES[Math.min(RATES.length - 1, Math.max(0, (at < 0 ? RATES.length : at) + by))]
  if (next) choose({ rate: next })
}

/** What the command bar has no words for, or only as a switch. */
const own = (s: AppState): Command[] => [
  { id: 'go-mail', label: 'Mail', run: () => s.openMail(ALL_INBOXES) },
  { id: 'dark', label: 'Dark mode', run: () => s.setTheme('dark') },
  { id: 'light', label: 'Light mode', run: () => s.setTheme('light') },
  { id: 'theme-system', label: 'Theme: follow the system', run: () => s.setTheme('system') },
  { id: 'quiet-on', label: 'Pause notifications', run: () => s.setPref('quietUntil', -1) },
  { id: 'quiet-off', label: 'Notifications on', run: () => s.setPref('quietUntil', 0) },
  { id: 'next-chat', label: 'Next chat', run: () => hotkeyActions.nextOpen(s) },
  { id: 'previous-chat', label: 'Previous chat', run: () => hotkeyActions.previousOpen(s) },
  { id: 'scroll-up', label: 'Scroll up', run: scroll(-1) },
  { id: 'scroll-down', label: 'Scroll down', run: scroll(1) },
  {
    id: 'scroll-end',
    label: 'Scroll to the end',
    run: () => {
      if (s.view === 'inbox' && s.activeKey) return hotkeyActions.latest(s)
      const el = reading()
      el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    },
  },
  { id: 'close', label: 'Close', run: () => close(s) },
  { id: 'focus-on', label: 'Hide the inbox', run: () => s.activeKey && s.setInboxHidden(true) },
  { id: 'focus-off', label: 'Show the inbox', run: () => s.setInboxHidden(false) },
  { id: 'faster', label: 'Talk faster', run: () => pace(1) },
  { id: 'slower', label: 'Talk slower', run: () => pace(-1) },
  {
    id: 'settings-handsfree',
    label: 'Settings: Hands-free',
    run: () => s.openSettings('handsfree'),
  },
  // Done by lib/handsfree.ts, after the goodbye.
  { id: 'hands-off', label: 'Turn off hands-free', run: () => undefined },
]

/** Everything that can be said now. The first one with an id counts. */
export function voiceCommands(s: AppState, now = Date.now()): Command[] {
  const open = s.view === 'inbox' && s.activeKey ? conversationByKey(s, s.activeKey, now) : null
  const all = [
    ...own(s),
    ...appCommands(s, now).filter((c) => !TOGGLES.has(c.id)),
    ...(open ? conversationCommands(s, open, now, true).filter((c) => ABOUT_CHAT.has(c.id)) : []),
  ]
  return [...new Map(all.reverse().map((c) => [c.id, c])).values()].reverse()
}

async function openChat(id: string): Promise<void> {
  const s = useStore.getState()
  // The window does not have every archived chat.
  if (!s.chats[id]) s.adoptChats([await getClient().chat(id)])
  if (conversationKeyOfChat(useStore.getState(), id)) s.openChat(id)
}

export const voiceWindow: VoiceWindow = {
  now() {
    const s = useStore.getState()
    const open =
      s.view === 'inbox' && s.activeKey ? conversationByKey(s, s.activeKey, Date.now()) : null
    return {
      commands: voiceCommands(s).map(({ id, label, keywords }) => ({
        id,
        label: td(label),
        keywords,
      })),
      chat: open?.chatIds[0],
      mail: ((s.view === 'mail' || mailBeside(s)) && s.mail.openId) || undefined,
    }
  },

  act({ run, open, open_mail }: VoiceAnswer) {
    const s = useStore.getState()
    if (run)
      voiceCommands(s)
        .find((c) => c.id === run)
        ?.run()
    if (open)
      void openChat(open).catch(() => s.showToast('Could not open this chat', { tone: 'error' }))
    if (open_mail) s.openMailLink(`mail:${open_mail}`)
  },
}
