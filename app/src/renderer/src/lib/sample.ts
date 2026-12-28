/**
 * Looking around with made-up chats. The core then runs on a temporary folder, and what the window
 * keeps (settings, drafts) is set aside and put back afterwards, so nothing of it stays behind.
 *
 * The mark is in the storage of the tab: it survives a reload, but not a restart of Atrium. When it
 * is gone and there is still something set aside, the person's own things go back.
 */
import { isExtra, isPane, startAgain } from './page'

const KEPT = 'atrium.before-sample'
const MARK = 'atrium.sample'
const CONNECT = 'atrium.after-sample'

type Kept = Record<string, string>

export function setAside(own: Storage, tab: Storage): void {
  const kept: Kept = {}
  for (let i = 0; i < own.length; i += 1) {
    const key = own.key(i)
    if (key !== null && key !== KEPT) kept[key] = own.getItem(key) ?? ''
  }
  own.setItem(KEPT, JSON.stringify(kept))
  tab.setItem(MARK, '1')
}

/** Does nothing while the made-up chats are on, or when nothing was set aside. */
export function putBack(own: Storage, tab: Storage): void {
  const raw = own.getItem(KEPT)
  if (raw === null || tab.getItem(MARK) !== null) return
  let kept: Kept
  try {
    kept = JSON.parse(raw) as Kept
  } catch {
    own.removeItem(KEPT)
    return
  }
  const now = Array.from({ length: own.length }, (_, i) => own.key(i))
  for (const key of now) if (key !== null && key !== KEPT && !(key in kept)) own.removeItem(key)
  for (const [key, value] of Object.entries(kept)) own.setItem(key, value)
  // Last: when this stops halfway, the next start does it again.
  own.removeItem(KEPT)
}

const isMarked = (): boolean => sessionStorage.getItem(MARK) !== null

/** From the click until the page loads again: what the core says meanwhile is not for this page. */
let switching = false
export const isSwitching = (): boolean => switching

/** Not in the browser or an older desktop shell, and other windows leave it to the main one. */
export const canLookAround = (): boolean => !!window.atrium?.setSample && (!isExtra || isPane)

export async function startSample(): Promise<void> {
  if (switching) return
  switching = true
  try {
    setAside(localStorage, sessionStorage)
    await window.atrium?.setSample(true)
    startAgain()
  } catch (error) {
    switching = false
    sessionStorage.removeItem(MARK)
    localStorage.removeItem(KEPT)
    throw error
  }
}

/** Back to the person's own Atrium; with `connect` it opens on the page that adds an account. */
export async function endSample(connect: boolean): Promise<void> {
  if (switching) return
  switching = true
  try {
    await window.atrium?.setSample(false)
    sessionStorage.removeItem(MARK)
    if (connect) sessionStorage.setItem(CONNECT, '1')
    startAgain()
  } catch (error) {
    switching = false
    throw error
  }
}

/** True once after `endSample(true)`. */
export function wantsToConnect(): boolean {
  const wanted = sessionStorage.getItem(CONNECT) !== null
  sessionStorage.removeItem(CONNECT)
  return wanted
}

/**
 * The page and the core can disagree, such as after the window was closed and opened again. Then
 * the real Atrium wins. True while that is put right: this connection must not be used.
 */
export function settleSample(sample: boolean): boolean {
  if (switching) return true
  if (sample === isMarked()) return false
  void endSample(false)
  return true
}
