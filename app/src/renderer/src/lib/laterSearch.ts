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
  const timer = setTimeout(() => {
    run(given.signal).then(
      (result) => !given.signal.aborted && done(result),
      () => !given.signal.aborted && failed(),
    )
  }, delayMs)
  return () => {
    clearTimeout(timer)
    given.abort()
  }
}
