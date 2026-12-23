/** Checks on what a release offers, before any of it is downloaded or run. No electron imports. */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { DEV_FLAG } from './devFlags'

/** Far above what an installer weighs (about 150 MB), far below what fills a disk. */
export const MAX_DOWNLOAD_BYTES = 600 * 1024 * 1024

/**
 * A local update server for tests: only with the developer flag, only on 127.0.0.1. Whoever can
 * add that flag can already swap the core binary (ATRIUM_CORE), so it opens nothing new.
 */
export function testFeed(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): string | null {
  const value = env.ATRIUM_UPDATE_FEED
  if (!argv.includes(DEV_FLAG) || !value) return null
  const match = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(value)
  return match ? value : null
}

/** Whether the updater may request this address, also after a redirect. */
export function isAllowedDownload(url: string, repoUrl: string, feed: string | null): boolean {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    return false
  }
  if (target.username || target.password) return false
  if (feed) return target.origin === feed
  if (target.protocol !== 'https:' || target.port) return false
  // GitHub serves release files from its own storage hosts after a redirect.
  if (target.hostname.endsWith('.githubusercontent.com')) return true
  const repo = new URL(repoUrl)
  // GitHub ignores capitals in the names of owners and repositories.
  const files = `${repo.pathname}/releases/`.toLowerCase()
  return target.origin === repo.origin && target.pathname.toLowerCase().startsWith(files)
}

/**
 * The metadata file electron-builder writes into a release. With the GitHub provider it is
 * "latest" for a beta too; which release to take is decided before (see pickUpdate).
 */
export function metadataName(platform: string): string {
  return platform === 'linux' ? 'latest-linux.yml' : 'latest.yml'
}

interface Metadata {
  version?: unknown
  path?: unknown
  files?: unknown
}

/**
 * Checks the update metadata of a release: the expected version, plain file names only (no other
 * host or folder), a SHA-512 for each and a sane size. Returns the reason it is refused, or null.
 */
export function refuseMetadata(info: Metadata, version: string): string | null {
  if (info.version !== version) return 'The update does not match its release.'
  const plain = (name: unknown): boolean => typeof name === 'string' && /^[\w][\w.-]*$/.test(name)
  if (info.path !== undefined && !plain(info.path)) return 'The update names an unexpected file.'
  if (!Array.isArray(info.files) || !info.files.length) return 'The update lists no files.'
  for (const item of info.files) {
    const file = (item ?? {}) as { url?: unknown; sha512?: unknown; size?: unknown }
    if (!plain(file.url)) return 'The update names an unexpected file.'
    if (typeof file.sha512 !== 'string' || file.sha512.length < 80) {
      return 'The update has no checksum.'
    }
    if (typeof file.size !== 'number' || file.size <= 0 || file.size > MAX_DOWNLOAD_BYTES) {
      return 'The update has an unexpected size.'
    }
  }
  return null
}

/** The SHA-256 of one file in a SHA256SUMS list. */
export function sumFor(list: string, name: string): string | null {
  for (const line of list.split('\n')) {
    const match = /^([0-9a-f]{64}) [ *](.+?)\r?$/.exec(line)
    if (match && match[2] === name) return match[1]!
  }
  return null
}

export async function fileHash(
  file: string,
  algorithm: 'sha256' | 'sha512',
  encoding: 'hex' | 'base64',
): Promise<string> {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest(encoding)
}
