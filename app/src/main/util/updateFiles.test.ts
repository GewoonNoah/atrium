import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MAX_DOWNLOAD_BYTES,
  fileHash,
  isAllowedDownload,
  metadataName,
  refuseMetadata,
  sumFor,
  testFeed,
} from './updateFiles'

const repo = 'https://github.com/IAMichan/atrium'
const local = 'http://127.0.0.1:8123'

describe('testFeed', () => {
  const env = { ATRIUM_UPDATE_FEED: local }
  it('needs the developer flag and 127.0.0.1', () => {
    expect(testFeed(['--atrium-dev'], env)).toBe(local)
    expect(testFeed([], env)).toBeNull()
    for (const other of [
      'https://example.com',
      'http://localhost:8123',
      'http://127.0.0.1.example.com:80',
      'http://127.0.0.1:8123@example.com',
      'http://127.0.0.1:8123/x',
    ]) {
      expect(testFeed(['--atrium-dev'], { ATRIUM_UPDATE_FEED: other })).toBeNull()
    }
  })
})

describe('isAllowedDownload', () => {
  it('allows our release files and GitHub storage over https only', () => {
    const ok = (url: string): boolean => isAllowedDownload(url, repo, null)
    expect(ok(`${repo}/releases/download/v1.0.0/latest.yml`)).toBe(true)
    // GitHub ignores capitals in names, and answers with its own spelling.
    expect(ok('https://github.com/iamichan/Atrium/releases/download/v1.0.0/latest.yml')).toBe(true)
    expect(ok('https://release-assets.githubusercontent.com/x?sig=1')).toBe(true)
    expect(ok('http://release-assets.githubusercontent.com/x')).toBe(false)
    expect(ok('https://github.com/someone/else/releases/download/v1/a.exe')).toBe(false)
    expect(ok(`${repo}/releases/../../other/a.exe`)).toBe(false)
    expect(ok('https://githubusercontent.com.example.com/a')).toBe(false)
    expect(ok('file:///c:/a.exe')).toBe(false)
    expect(ok('nonsense')).toBe(false)
  })

  it('allows only the test server under test', () => {
    expect(isAllowedDownload(`${local}/download/v2/a.exe`, repo, local)).toBe(true)
    expect(isAllowedDownload(`${repo}/releases/download/v2/a.exe`, repo, local)).toBe(false)
  })
})

describe('refuseMetadata', () => {
  const file = { url: 'Atrium-win-x64.exe', sha512: 'a'.repeat(88), size: 1000 }
  const info = { version: '1.1.0', path: file.url, files: [file] }

  it('accepts what electron-builder writes', () => {
    expect(refuseMetadata(info, '1.1.0')).toBeNull()
  })

  it('refuses another version, host, folder, a missing hash and a huge file', () => {
    expect(refuseMetadata(info, '1.2.0')).toMatch(/does not match/)
    const withFile = (over: object): string | null =>
      refuseMetadata({ version: '1.1.0', files: [{ ...file, ...over }] }, '1.1.0')
    expect(withFile({ url: 'https://example.com/a.exe' })).toMatch(/unexpected file/)
    expect(withFile({ url: '../a.exe' })).toMatch(/unexpected file/)
    expect(withFile({ sha512: undefined })).toMatch(/checksum/)
    expect(withFile({ size: MAX_DOWNLOAD_BYTES + 1 })).toMatch(/size/)
    expect(refuseMetadata({ ...info, path: '/evil' }, '1.1.0')).toMatch(/unexpected file/)
    expect(refuseMetadata({ version: '1.1.0', files: [] }, '1.1.0')).toMatch(/no files/)
  })
})

describe('release files', () => {
  it('names the metadata per system, for betas too', () => {
    expect(metadataName('win32')).toBe('latest.yml')
    expect(metadataName('linux')).toBe('latest-linux.yml')
  })

  it('reads SHA256SUMS', () => {
    const sum = 'ab'.repeat(32)
    expect(sumFor(`${sum}  Atrium-mac-x64.zip\n`, 'Atrium-mac-x64.zip')).toBe(sum)
    expect(sumFor(`${sum}  Atrium-mac-x64.zip\n`, 'Atrium-mac-arm64.zip')).toBeNull()
  })

  it('hashes a file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'atrium-hash-'))
    const file = join(folder, 'a')
    await writeFile(file, 'abc')
    expect(await fileHash(file, 'sha256', 'hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    await rm(folder, { recursive: true, force: true })
  })
})
