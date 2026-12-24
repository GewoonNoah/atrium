import { td, uiLanguage } from '@/lib/i18n'
import { useEffect } from 'react'
import { Logo } from '@/components/Logo'
import { LogoLoading } from '@/components/LogoLoading'
import { useActiveConversation } from '@/hooks/useConversations'
import { useHere } from '@/hooks/useHere'
import { useShortcuts } from '@/hooks/useShortcuts'
import { useViewing } from '@/hooks/useViewing'
import { unreadBadgeTotal } from '@/lib/chats'
import { watchPrefs, type TextSize } from '@/lib/prefs'
import { applyTheme, watchSystemTheme } from '@/lib/theme'
import { useStore } from '@/store'
import { useCalls } from '@/calls'
import { later } from '@/lib/later'
import { AgentRequests } from './features/AgentRequests'
import { Conversation } from './features/Conversation'
import { Handsfree } from './features/Handsfree'
import { MailBridge } from './features/mail/MailBridge'
import { MailDialogs } from './features/mail/MailDialogs'
import { Overlays } from './features/Overlays'
import { ApprovalRequests } from './features/sync/ApprovalRequests'
import { SyncBridge } from './features/sync/SyncBridge'
import { Shell, TitleBar } from './features/Shell'
import { UpdateNotice } from './features/UpdateNotice'
import { isWebVersion } from '@/lib/web'

const Calls = later(() => import('./features/Calls').then((m) => m.Calls))

const ZOOM: Record<TextSize, number> = { small: 0.9, normal: 1, large: 1.12, huge: 1.25 }

export function App() {
  useShortcuts()
  const status = useStore((s) => s.coreStatus)
  const loaded = useStore((s) => s.loaded)
  const solo = useStore((s) => s.soloKey !== null)
  const calls = useCalls(
    (s) => !!s.mine || !!s.starting || !!s.over || Object.keys(s.calls).length > 0,
  )
  return (
    <div className="app">
      <TitleBar />
      {status === 'failed' ? (
        <CoreFailed />
      ) : status === 'connecting' && !loaded ? (
        <Starting />
      ) : solo ? (
        <div className="shell solo">
          <Conversation />
        </div>
      ) : (
        <Shell />
      )}
      {!solo && <UpdateNotice />}
      {!solo && <AgentRequests />}
      {!solo && <ApprovalRequests />}
      {!solo && <Handsfree />}
      {!solo && <MailDialogs />}
      <Overlays />
      {calls && <Calls />}
      <SyncBridge />
      <SystemHooks />
      {!solo && <MailBridge />}
    </div>
  )
}

function Starting() {
  return (
    <div className="stage" role="status" aria-label="Starting Atrium">
      <LogoLoading />
    </div>
  )
}

function CoreFailed() {
  const message = useStore((s) => s.coreMessage)
  return (
    <div className="stage" role="alert">
      <Logo size={52} />
      <h1>Atrium could not start</h1>
      <p>
        The part that talks to your networks did not start. Your messages are still on this
        computer.
      </p>
      {message && <code>{td(message)}</code>}
      <button className="btn primary" onClick={() => void useStore.getState().retryCore()}>
        Try again
      </button>
    </div>
  )
}

/**
 * Keeps the world outside React in step: theme, badge, notifications and read state. A component
 * of its own, because it follows every chat: as a hook in App each message rendered the whole app.
 */
function SystemHooks(): null {
  const theme = useStore((s) => s.prefs.theme)
  useEffect(() => {
    applyTheme(theme)
    window.atrium?.setTheme(theme)
    // Not in an older desktop shell or in the browser.
    window.atrium?.setLanguage?.(uiLanguage)
    if (theme !== 'system') return
    return watchSystemTheme(() => {
      applyTheme('system')
      // Re-render the parts that show which theme is active.
      useStore.setState((s) => ({ prefs: { ...s.prefs } }))
    })
  }, [theme])

  const zoom = useStore((s) => ZOOM[s.prefs.textSize])
  useEffect(() => {
    if (window.atrium) window.atrium.setZoom(zoom)
    // A page cannot zoom its own tab, so in the browser the text itself grows.
    else document.documentElement.style.setProperty('--text-scale', String(zoom))
  }, [zoom])
  useEffect(() => watchPrefs((prefs) => useStore.setState({ prefs })), [])

  // A held message goes out when the app closes, not into the void.
  useEffect(() => {
    const flush = (): void => useStore.getState().flushHeld()
    window.addEventListener('beforeunload', flush)
    return () => window.removeEventListener('beforeunload', flush)
  }, [])

  const solo = useStore((s) => s.soloKey !== null)
  const chats = useStore((s) => s.chats)
  const labels = useStore((s) => s.labels)
  const channels = useStore((s) => s.prefs.channelsInInbox)
  const unread = unreadBadgeTotal(Object.values(chats), labels, Date.now(), channels)
  useEffect(() => {
    if (isWebVersion) {
      // On the icon of a page that was put on the home screen or in the taskbar.
      void navigator.setAppBadge?.(unread).catch(() => undefined)
    } else if (!solo) window.atrium?.setBadgeCount(unread)
  }, [unread, solo])

  useEffect(
    () =>
      window.atrium?.onNotificationClick((id) => {
        const s = useStore.getState()
        if (/^mail(box)?:/.test(id)) s.openMailLink(id)
        // Work of an agent does not always belong to a chat.
        else if (id) s.openChat(id)
      }),
    [],
  )

  useViewing()
  useHere()

  // Messages that arrive in the open conversation are read as soon as the window has focus.
  const active = useActiveConversation()
  const view = useStore((s) => s.view)
  // After a jump to an old message the new ones are not on the screen yet.
  const held = useStore((s) => s.unreadHeld)
  const key =
    view === 'inbox' && active && active.unread > 0 && active.key !== held ? active.key : null
  useEffect(() => {
    if (!key) return
    const read = (): void => {
      if (document.hasFocus()) useStore.getState().markConversationRead(key)
    }
    read()
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [key])
  return null
}
