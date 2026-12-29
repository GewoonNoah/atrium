/** Which pages and cookies a sign-in window may read from. Pure, no electron imports. */

function bare(domain: string): string {
  return domain.trim().toLowerCase().replace(/^\./, '').replace(/\.$/, '')
}

/** True for the same host or a subdomain of it, never for a name that only ends the same way. */
export function hostWithin(host: string, domain: string): boolean {
  const h = bare(host)
  const d = bare(domain)
  if (!h || !d) return false
  return h === d || h.endsWith(`.${d}`)
}

/** A cookie's domain attribute against the domain the network asked for. */
export function cookieDomainMatches(cookieDomain: string | undefined, wanted: string): boolean {
  return hostWithin(cookieDomain ?? '', wanted)
}

/** The domain to read a cookie from: the one requested, or else the host of the target. */
export function cookieScope(requested: string | undefined, targetHost: string): string {
  return bare(requested || '') || bare(targetHost)
}

/** Hosts whose pages may be read: the target and the cookie domains the network named. */
export function allowedHosts(
  targetHost: string,
  cookieDomains: Array<string | undefined>,
): string[] {
  const out = new Set([bare(targetHost)])
  for (const d of cookieDomains) if (d && bare(d)) out.add(bare(d))
  return [...out]
}

export function pageAllowed(pageUrl: string, allowed: string[]): boolean {
  try {
    const url = new URL(pageUrl)
    if (url.protocol !== 'https:') return false
    return allowed.some((domain) => hostWithin(url.hostname, domain))
  } catch {
    return false
  }
}

/**
 * The address a sign-in ended on, when that is what the network asked for. It is taken from the
 * navigation itself: the window can still show the page before it for a moment.
 */
export function redirectValue(
  url: string,
  name: string,
  pattern: RegExp | null,
  allowed: string[],
): string | null {
  if (!pattern?.test(url) || !pageAllowed(url, allowed)) return null
  return name ? new URL(url).searchParams.get(name) : url
}

/** Window title that always shows where the user is typing. */
export function loginTitle(pageUrl: string): string {
  try {
    return `Sign in to ${new URL(pageUrl).hostname}`
  } catch {
    return 'Sign in'
  }
}

/**
 * Wraps a script so that it checks the page's own origin at the moment it runs, inside the page:
 * a page that navigated between our check and the delivery of the script gets nothing. `code` runs
 * like a plain executeJavaScript string (the answer is the value of its last expression). It is
 * part of the script itself and not given to eval: the pages of a Slack workspace forbid eval, and
 * the sign-in then never got past them.
 */
export function guardedScript(code: string, allowed: string[]): string {
  return `if (((allowed, host) =>
  location.protocol === 'https:' && allowed.some((d) => host === d || host.endsWith('.' + d))
)(${JSON.stringify(allowed.map(bare))}, location.hostname.toLowerCase())) {
${code}
} else {
  null
}`
}

/** Whether a request may be inspected for sign-in data: only to the hosts the network named. */
export function requestAllowed(url: string, allowed: string[]): boolean {
  return pageAllowed(url, allowed)
}
