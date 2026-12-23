/** Turns raw errors from the core into something a person can act on. */
export function friendlyError(text: string, network: string): string {
  // Nobody scanned the QR code of Discord in time; the connection itself was fine.
  if (/remoteauth failed: (timed out after|.*reason = "Handshake Timeout")/.test(text)) {
    return 'This sign-in took too long and was closed. Start again to get a new one.'
  }
  // "Refused" alone is not enough: a network that refuses an account was reached.
  if (
    /\bdial\b|timeout|timed out|connection refused|actively refused|unreachable|no such host|\bEOF\b|network is|deadline/i.test(
      text,
    )
  ) {
    return `Atrium could not reach ${network}. Check your internet connection, then try again.`
  }
  if (/\b(login|session|sign-in)\b.*\b(expired|not found|unknown|closed)\b/i.test(text)) {
    return 'This sign-in took too long and was closed. Start again to get a new one.'
  }
  return text
}
