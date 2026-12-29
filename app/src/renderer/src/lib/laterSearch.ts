/** Start right away after a pause. Only wait when keystrokes are arriving in a burst. */
export function typingDelay(pauseMs: number): () => number {
  let last = -Infinity
  return () => {
    const now = performance.now()
    const typing = now - last < pauseMs
    last = now
    return typing ? pauseMs : 0
  }
}

/**
 * Searches after a pause in typing. Calling what it returns drops the search: a request that is
 * already out is aborted, which stops the query in the core, so old searches do not queue up
 * behind the one that counts.
 */
export function laterSearch<T>(
  delayMs: number,
  run: (signal: AbortSignal) => Promise<T>,
  done: (result: T) => void,
  failed: () => void = () => undefined,
): () => void {
  const given = new AbortController()
  const start = () => {
    run(given.signal).then(
      (result) => !given.signal.aborted && done(result),
      () => !given.signal.aborted && failed(),
    )
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  if (delayMs > 0) timer = setTimeout(start, delayMs)
  else start()
  return () => {
    clearTimeout(timer)
    given.abort()
  }
}

/**
 * An input handler can start the request before the UI renders. Seeing the same key again
 * after rendering keeps that request, including its place in a burst of keystrokes.
 */
export function latestSearch<T>(pauseMs: number, done: (value: T) => void, clear: () => void) {
  const delay = typingDelay(pauseMs)
  let current: string | null = null
  let secondary = false
  let cancel: (() => void) | undefined
  function stop(): void {
    cancel?.()
    cancel = undefined
    current = null
  }
  function start(
    key: string | null,
    run: (key: string, signal: AbortSignal) => Promise<T>,
    defer = false,
  ): void {
    if (key === current && (key === null || secondary === defer)) return
    stop()
    if (key === null) return clear()
    current = key
    secondary = defer
    cancel = laterSearch(defer ? pauseMs : delay(), (signal) => run(key, signal), done, clear)
  }
  return { start, stop }
}
