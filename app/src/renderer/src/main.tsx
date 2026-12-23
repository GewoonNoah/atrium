import '@/web/early'
import '@/lib/sampleEarly'
import '@fontsource-variable/inter'
import '@fontsource-variable/instrument-sans'
import '@fontsource-variable/jetbrains-mono'
import '@/features/customize/early'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/thread.css'
import './styles/composer.css'
import './styles/panels.css'
import './styles/dialogs.css'
import './styles/viewer.css'
import './styles/pages.css'
import './styles/customize.css'
import './styles/sync.css'
import './styles/status.css'
import './styles/stats.css'
import './styles/moments.css'
import './styles/handsfree.css'
import './styles/actions.css'
import './styles/mail.css'
import './styles/infaris.css'
import './styles/zinc.css'
import './styles/gate.css'
import './styles/small.css'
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
