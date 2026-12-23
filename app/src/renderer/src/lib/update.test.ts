import { describe, expect, it } from 'vitest'
import { noticeVersion, releaseUrl, updateText } from './update'

describe('update texts', () => {
  it('says where the download stands', () => {
    expect(updateText({ auto: true, status: 'downloading', version: '1.2.0', percent: 40 })).toBe(
      'Downloading version 1.2.0: 40%',
    )
  })

  it('tells a copy that cannot update itself what to do', () => {
    const text = updateText({ auto: true, status: 'available', version: '1.2.0', reason: 'msi' })
    expect(text).toContain('Version 1.2.0 is available.')
    expect(text).toContain('cannot update itself')
  })

  it('links to the changes of a version', () => {
    expect(releaseUrl('1.2.0-beta.1')).toMatch(
      /\/IAMichan\/Atrium\/releases\/tag\/v1\.2\.0-beta\.1$/,
    )
  })

  it('only shows a notice when a person can act', () => {
    expect(noticeVersion({ auto: true, status: 'ready', version: '1.2.0' })).toBe('1.2.0')
    expect(noticeVersion({ auto: true, status: 'checking' })).toBeNull()
    expect(
      noticeVersion({ auto: true, status: 'error', message: 'x', version: '1.2.0' }),
    ).toBeNull()
    expect(noticeVersion(null)).toBeNull()
  })
})
