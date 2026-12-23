import { putBack } from './sample'

// Imported by main.tsx before anything reads the stored settings. A window with one chat leaves
// it to the main window, because it has a tab storage of its own.
if (!new URLSearchParams(location.search).has('chat')) putBack(localStorage, sessionStorage)
