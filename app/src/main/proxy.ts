import { session, type AuthInfo, type Session } from 'electron'
import { setProxyCredentials } from './http'
import { PROXY_BYPASS, parseProxy, proxyRules, type ProxyInfo } from './util/settings'

let active: ProxyInfo | null = null

/** Tells every Chromium session (also sign-in windows) where to go. Empty follows the system. */
export function applyProxy(ses: Session): Promise<void> {
  return active
    ? ses.setProxy({
        mode: 'fixed_servers',
        proxyRules: proxyRules(active),
        // The app talks to its core on 127.0.0.1: never through a proxy.
        proxyBypassRules: PROXY_BYPASS,
      })
    : ses.setProxy({ mode: 'system' })
}

export async function setActiveProxy(url: string): Promise<void> {
  const info = url ? parseProxy(url) : null
  if (info && 'error' in info) throw new Error(info.error)
  const previous = active
  active = info
  try {
    await applyProxy(session.defaultSession)
  } catch (error) {
    active = previous
    throw error
  }
  setProxyCredentials(
    active?.username
      ? { host: active.host, user: active.username, password: active.password }
      : null,
  )
}

/** The proxy for a program that Atrium starts, or null without one. */
export function proxyForPrograms(): string | null {
  if (!active) return null
  if (!/^https?:/i.test(active.url))
    throw new Error('Claude Code cannot use the SOCKS proxy that is set in Atrium.')
  return active.url
}

/** Answers a proxy's sign-in prompt with the stored credentials (never for other servers). */
export function proxyLogin(authInfo: AuthInfo): { user: string; password: string } | null {
  if (!authInfo.isProxy || !active?.username || authInfo.host !== active.host) return null
  return { user: active.username, password: active.password }
}
