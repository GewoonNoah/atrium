import '@/features/customize/early'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { startAppearance } from '@/features/customize/live'
import { watchLongPress } from '@/lib/longPress'
import { wantsToConnect } from '@/lib/sample'
import { watchSpeech } from '@/lib/voiceText'
import { applyTheme } from '@/lib/theme'
import { useStore } from '@/store'
import { App } from './App'

applyTheme(useStore.getState().prefs.theme)
startAppearance()
watchLongPress()
watchSpeech()
if (window.atrium) document.documentElement.dataset.chrome = 'desktop'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root')
const page = createRoot(root)
// Written out here, so the build sees that the app does not need this chunk.
if (import.meta.env.VITE_ATRIUM_WEB === true) {
  void import('@/web/WebApp').then(({ WebApp }) =>
    page.render(
      <StrictMode>
        <WebApp />
      </StrictMode>,
    ),
  )
} else {
  page.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  if (wantsToConnect()) useStore.getState().setView('add-account')
  void useStore.getState().connect()
}
