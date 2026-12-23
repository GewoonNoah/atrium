/** The core forgets an open chat after 75 seconds without a word. */
export const REPEAT_MS = 30_000

/**
 * Says that the user looks at something as long as the window has focus, and repeats it. Returns
 * how to stop, which also takes it back.
 */
export function whileFocused(tell: (viewing: boolean) => void): () => void {
  let viewing = false
  const say = (on: boolean): void => {
    if (!on && !viewing) return
    viewing = on
    tell(on)
  }
  const check = (): void => say(document.hasFocus())
  const leave = (): void => say(false)
  check()
  const timer = setInterval(check, REPEAT_MS)
  window.addEventListener('focus', check)
  window.addEventListener('blur', leave)
  return () => {
    clearInterval(timer)
    window.removeEventListener('focus', check)
    window.removeEventListener('blur', leave)
    leave()
  }
}
