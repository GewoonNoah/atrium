import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dressMenu } from './linuxMenu'

vi.mock('electron', () => ({ app: { isPackaged: false }, nativeImage: {} }))
vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

let dir: string
const at = (path: string): string => join(dir, path)
const read = (path: string): string => readFileSync(at(path), 'utf8')
const put = (path: string, text: string): string => {
  mkdirSync(dirname(at(path)), { recursive: true })
  writeFileSync(at(path), text)
  return at(path)
}
const entry = 'home/applications/atrium-app.desktop'
const themed = 'home/icons/hicolor/256x256/apps/atrium-app.png'

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atrium-menu-'))
  vi.stubEnv('XDG_DATA_HOME', at('home'))
  vi.stubEnv('XDG_DATA_DIRS', at('system'))
  vi.stubEnv('APPIMAGE', undefined)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

it('gives a .deb an entry of the user for each colour, and takes it away again', async () => {
  const system = '[Desktop Entry]\nExec=/opt/Atrium/atrium-app %U\nIcon=atrium-app\n'
  put('system/applications/atrium-app.desktop', system)
  for (const name of ['1.png', '2.png']) {
    const own = put(name, name)
    await dressMenu(own)
    expect(read(entry)).toContain(`\nIcon=${own}\n`)
    expect(read(themed)).toBe(name)
  }
  await dressMenu(null)
  expect(existsSync(at(entry))).toBe(false)
  expect(existsSync(at(themed))).toBe(false)
  expect(read('system/applications/atrium-app.desktop')).toBe(system)
})

it('lets the desktop see a new icon for an entry that somebody made', async () => {
  const mine = '[Desktop Entry]\nExec=mine\nIcon=atrium-app\n'
  put(entry, mine)
  put(themed, 'old')
  const theme = at('home/icons/hicolor')
  utimesSync(theme, 1, 1)
  const own = put('1.png', 'new')
  await dressMenu(own)
  expect(read(entry)).toBe(mine)
  expect(read(themed)).toBe('new')
  expect(statSync(theme).mtimeMs).toBeGreaterThan(1000)
  // The next start changes nothing.
  utimesSync(theme, 1, 1)
  await dressMenu(own)
  expect(statSync(theme).mtimeMs).toBe(1000)
})
