import '@/lib/paneBridge'
import '@/web/early'
import '@/lib/sampleEarly'
import '@fontsource-variable/inter'
import '@fontsource-variable/instrument-sans'
import '@fontsource-variable/jetbrains-mono'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/toast.css'
import './styles/thread.css'
import './styles/composer.css'
import './styles/staging.css'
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
import './styles/calls.css'
import './styles/actions.css'
import './styles/mail.css'
import './styles/calendar.css'
import './styles/infaris.css'
import './styles/zinc.css'
import './styles/gate.css'
import './styles/small.css'
import './styles/split.css'
import './styles/lock.css'
import './styles/titlebar.css'
import { loadLanguage } from '@/lib/i18n'
import { painted } from '@/web/painted'
import { followNewAddress, isMoving } from '@/web/session'

// Many texts are read once, when their file loads. So the language comes first, then the app.
const language = loadLanguage()
// In the browser the page shows something already; that goes first.
const first = import.meta.env.VITE_ATRIUM_WEB === true ? painted() : undefined
const start = (): Promise<unknown> => Promise.all([language, first]).then(() => import('./start'))
if (import.meta.env.VITE_ATRIUM_WEB !== true) void start()
else if (isMoving())
  void language
    .then(() => import('@/web/move'))
    .then(({ goOnMoving }) => goOnMoving())
    .then((left) => (left ? undefined : start()))
else if (!followNewAddress()) void start()
