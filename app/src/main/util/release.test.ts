import { describe, expect, it } from 'vitest'
import { pickUpdate, releaseInAddress, releasesInFeed, releasesPath } from './release'

const repo = 'https://github.com/o/r'
const release = (tag: string, extra = {}) => ({
  tag_name: tag,
  html_url: `${repo}/releases/tag/${tag}`,
  draft: false,
  ...extra,
})

// The repository went from "atrium" to "Atrium", and no Atrium found an update any more.
describe('a repository whose name got other capitals', () => {
  const renamed = 'https://github.com/O/R/releases/tag/v1.1.0'
  it('is still ours', () => {
    const list = [release('v1.1.0', { html_url: renamed })]
    expect(pickUpdate(list, '1.0.0', repo, false)).toMatchObject({
      version: '1.1.0',
      url: `${repo}/releases/tag/v1.1.0`,
    })
    expect(releasesInFeed(`<link href="${renamed}"/>`, repo)).toEqual([{ tag_name: 'v1.1.0' }])
    expect(releaseInAddress(renamed, repo)).toEqual({ tag_name: 'v1.1.0' })
  })
  it('does not let another one in', () => {
    const other = 'https://github.com/O/R2/releases/tag/v1.1.0'
    expect(pickUpdate([release('v1.1.0', { html_url: other })], '1.0.0', repo, false)).toBeNull()
    expect(releasesInFeed(`<link href="${other}"/>`, repo)).toEqual([])
    expect(releaseInAddress(other, repo)).toBeNull()
  })
})

describe('releasesPath', () => {
  it('only shows betas to someone who wants them', () => {
    expect(releasesPath(true)).toBe('/releases?per_page=10')
    expect(releasesPath(false)).toBe('/releases/latest')
  })
})

describe('pickUpdate', () => {
  it('takes the newest of a list, whatever the order', () => {
    const list = ['v0.1.0-beta.2', 'v0.1.0-beta.10', 'v0.1.0-beta.9'].map((t) => release(t))
    expect(pickUpdate(list, '0.1.0-beta.1', repo, true)).toMatchObject({
      version: '0.1.0-beta.10',
      url: `${repo}/releases/tag/v0.1.0-beta.10`,
    })
    expect(pickUpdate([...list, release('v0.1.0')], '0.1.0-beta.1', repo, true)?.version).toBe(
      '0.1.0',
    )
  })

  it('finds nothing when this is the newest', () => {
    expect(pickUpdate([release('v0.1.0-beta.1')], '0.1.0-beta.1', repo, true)).toBeNull()
    expect(pickUpdate(release('v0.1.0'), '0.1.0', repo, true)).toBeNull()
    expect(pickUpdate([], '0.1.0-beta.1', repo, true)).toBeNull()
  })

  it('skips drafts, other repositories and odd answers', () => {
    const list = [
      release('v9.0.0', { draft: true }),
      release('v8.0.0', { html_url: 'https://example.com/v8' }),
      release('banana'),
      null,
      { message: 'x' },
    ]
    expect(pickUpdate(list, '0.1.0-beta.1', repo, true)).toBeNull()
    expect(pickUpdate(null, '0.1.0', repo, true)).toBeNull()
  })

  it('gives only stable versions to someone who wants no betas, never an older one', () => {
    const list = [release('v1.1.0-beta.1'), release('v0.9.0'), release('v1.0.1')]
    expect(pickUpdate(list, '1.0.0', repo, false)?.version).toBe('1.0.1')
    expect(pickUpdate(list, '1.0.0-beta.4', repo, false)?.version).toBe('1.0.1')
    expect(pickUpdate([release('v0.9.0')], '1.0.0', repo, true)).toBeNull()
    expect(pickUpdate(release('v2.0.0/../x'), '1.0.0', repo, true)).toBeNull()
  })

  it('keeps giving betas after an update to a stable version', () => {
    const list = [release('v1.0.0'), release('v1.1.0-beta.1')]
    expect(pickUpdate(list, '1.0.0', repo, true)?.version).toBe('1.1.0-beta.1')
  })

  it('keeps the file sizes of the release', () => {
    const picked = pickUpdate(
      release('v1.0.1', { assets: [{ name: 'latest.yml', size: 300 }, { name: 7 }] }),
      '1.0.0',
      repo,
      false,
    )
    expect([...picked!.assets!]).toEqual([['latest.yml', 300]])
  })
})

describe('releasesInFeed', () => {
  const entry = (href: string) =>
    `<entry><link rel="alternate" type="text/html" href="${href}"/><title>x</title></entry>`

  it('reads the tags of our own releases only', () => {
    const xml = [
      '<feed><link rel="alternate" href="https://github.com/o/r/releases"/>',
      entry('https://github.com/o/r/releases/tag/v0.1.0-beta.3'),
      entry('https://example.com/o/r/releases/tag/v9.0.0'),
      entry('https://github.com/o/r/releases/tag/v0.1.0-beta.2'),
      '</feed>',
    ].join('\n')
    const found = releasesInFeed(xml, 'https://github.com/o/r')
    expect(found.map((r) => r.tag_name)).toEqual(['v0.1.0-beta.3', 'v0.1.0-beta.2'])
    const picked = pickUpdate(found, '0.1.0-beta.1', 'https://github.com/o/r', true)
    expect(picked).toMatchObject({ version: '0.1.0-beta.3', assets: null })
    expect(releasesInFeed('<html>', 'https://github.com/o/r')).toEqual([])
  })
})

describe('releaseInAddress', () => {
  it('reads the tag of our own release only', () => {
    const url = 'https://github.com/o/r'
    expect(releaseInAddress(`${url}/releases/tag/v1.2.0`, url)).toEqual({ tag_name: 'v1.2.0' })
    // Where GitHub sends you when there is no stable release yet.
    expect(releaseInAddress(`${url}/releases`, url)).toBeNull()
    expect(releaseInAddress('https://example.com/o/r/releases/tag/v9.0.0', url)).toBeNull()
  })
})
