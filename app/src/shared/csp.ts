const LOCAL = 'http://127.0.0.1:*'
/** Documents that the viewer shows in a frame, see main/inlineReader.ts. */
export const READER_ORIGIN = 'atrium://reader'

const LOCAL_WS = 'ws://127.0.0.1:*'

/** Content security policy for the renderer. Dev relaxes script/style rules for Vite HMR. */
export function buildCsp(dev: boolean): string {
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:', LOCAL],
    'media-src': ["'self'", 'data:', 'blob:', LOCAL],
    'font-src': ["'self'", 'data:'],
    'connect-src': [
      "'self'",
      LOCAL,
      LOCAL_WS,
      ...(dev ? ['ws://localhost:*', 'http://localhost:*'] : []),
    ],
    // The HTML of a mail, from the core. Its own policy there allows no scripts. And documents.
    'frame-src': [LOCAL, READER_ORIGIN],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  }
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ')
}
