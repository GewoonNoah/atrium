import '@/features/customize/early'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { startAppearance } from '@/features/customize/live'
import { startLock } from '@/features/lock/follow'
import { watchArrowKeys } from '@/lib/arrowKeys'
import { allowHaptics, watchTicks } from '@/lib/haptics'
import { watchLongPress } from '@/lib/longPress'
import { startPrivacyScreen } from '@/lib/privacyScreen'
import { wantsToConnect } from '@/lib/sample'
import { followFront } from '@/lib/front'
import { useHands } from '@/lib/handsfree'
import { isPane, leads } from '@/lib/page'
import { isOver, isSplit, startSplit } from '@/lib/split'
import { reloadPage } from '@/lib/webUpdate'
import { watchSpeech } from '@/lib/voiceText'
import { applyTheme } from '@/lib/theme'
import { AppBoundary } from '@/components/ErrorBoundary'
import { useStore } from '@/store'
import { App } from './App'

applyTheme(useStore.getState().prefs.theme)
startAppearance()
startLock()
startPrivacyScreen()
watchLongPress()
allowHaptics(useStore.getState().prefs.haptics)
useStore.subscribe((s) => allowHaptics(s.prefs.haptics))
watchTicks()
watchArrowKeys()
watchSpeech()
followFront(leads(useStore.getState()), () => {
  const s = useStore.getState()
  if (s.soloKey) return s.soloKey
  // The panes lie over this page, and tell what they show themselves.
  if (!isPane && isSplit() && !isOver(s.view)) return null
  if (s.view === 'mail') return 'mail'
  return s.view === 'inbox' ? s.activeKey : null
})
if (!isPane && !useStore.getState().soloKey)
  startSplit({ handsfree: () => useHands.getState().toggle(), reload: () => void reloadPage() })
// The title bar is part of the page around a pane, and some systems have their own.
if (window.atrium?.titleBar && !isPane) {
  document.documentElement.dataset.chrome = 'desktop'
  // macOS has its buttons at the left, above the rail (styles/titlebar.css).
  document.documentElement.dataset.controls = window.atrium.platform === 'darwin' ? 'left' : 'right'
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root')
const page = createRoot(root)
// Written out here, so the build sees that the app does not need this chunk.
if (import.meta.env.VITE_ATRIUM_WEB === true) {
  void import('@/web/WebApp').then(({ WebApp }) =>
    page.render(
      <StrictMode>
        <AppBoundary>
          <WebApp />
        </AppBoundary>
      </StrictMode>,
    ),
  )
} else {
  page.render(
    <StrictMode>
      <AppBoundary>
        <App />
      </AppBoundary>
    </StrictMode>,
  )
  if (wantsToConnect()) useStore.getState().setView('add-account')
  void useStore.getState().connect()
}
