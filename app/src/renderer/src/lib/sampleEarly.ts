import { isExtra } from './page'
import { putBack } from './sample'

// Imported by main.tsx before anything reads the stored settings. Another window leaves it to the
// main one, because it has a tab storage of its own.
if (!isExtra && !new URLSearchParams(location.search).has('chat'))
  putBack(localStorage, sessionStorage)
