import { isNewer, parseVersion } from './semver'

interface Release {
  tag_name?: unknown
  html_url?: unknown
  draft?: unknown
  assets?: unknown
}

export interface PickedRelease {
  version: string
  tag: string
  /** The page of the release, always in our own repository. */
  url: string
  /** File names of the release with their size in bytes; null when the answer did not list them. */
  assets: Map<string, number> | null
}

/** GitHub ignores capitals in the names of owners and repositories, and so must this. */
const startsWith = (address: string, start: string): boolean =>
  address.slice(0, start.length).toLowerCase() === start.toLowerCase()

/**
 * Who wants betas looks through the list; the "latest release" of GitHub never is one. GitHub sorts
 * the releases of one day by name, so beta.100 comes after beta.99 to beta.90: look at enough of
 * them to cover a busy day.
 */
export function releasesPath(betas: boolean): string {
  return betas ? '/releases?per_page=30' : '/releases/latest'
}

function assetSizes(value: unknown): Map<string, number> | null {
  if (!Array.isArray(value)) return null
  const sizes = new Map<string, number>()
  for (const item of value) {
    const asset = (item ?? {}) as { name?: unknown; size?: unknown }
    if (typeof asset.name === 'string' && typeof asset.size === 'number') {
      sizes.set(asset.name, asset.size)
    }
  }
  return sizes
}

/**
 * The newest release in GitHub's answer (one release or a list) that is newer than `current`, so
 * never a downgrade. Betas only count for someone who wants them.
 */
export function pickUpdate(
  answer: unknown,
  current: string,
  repoUrl: string,
  betas: boolean,
): PickedRelease | null {
  let best: PickedRelease | null = null
  for (const item of Array.isArray(answer) ? answer : [answer]) {
    const release = (item ?? {}) as Release
    const tag = release.tag_name
    if (release.draft === true || typeof tag !== 'string') continue
    // Only ever point at our own repository, whatever the answer says.
    if (typeof release.html_url === 'string' && !startsWith(release.html_url, `${repoUrl}/`)) {
      continue
    }
    const version = tag.replace(/^v/, '')
    // The tag ends up in addresses and file checks: nothing but a plain version.
    const parsed = /^[0-9A-Za-z.+-]+$/.test(version) ? parseVersion(version) : null
    if (!parsed || (parsed.pre.length && !betas)) continue
    if (isNewer(version, best?.version ?? current)) {
      best = {
        version,
        tag,
        url: `${repoUrl}/releases/tag/${encodeURIComponent(tag)}`,
        assets: assetSizes(release.assets),
      }
    }
  }
  return best
}

/**
 * The releases in GitHub's Atom feed, in the shape `pickUpdate` reads. The API allows 60 questions
 * an hour per internet address, which an office can use up; the feed has no such limit.
 */
export function releasesInFeed(xml: string, repoUrl: string): { tag_name: string }[] {
  const start = `${repoUrl}/releases/tag/`
  return [...xml.matchAll(/href="([^"]*)"/g)]
    .map(([, address = '']) => address)
    .filter((address) => startsWith(address, start))
    .map((address) => ({ tag_name: address.slice(start.length) }))
}

/** The release an address of our own repository points at; null for any other address. */
export function releaseInAddress(address: string, repoUrl: string): { tag_name: string } | null {
  const start = `${repoUrl}/releases/tag/`
  return startsWith(address, start) ? { tag_name: address.slice(start.length) } : null
}
