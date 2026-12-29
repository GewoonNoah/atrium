import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  dressedEntry,
  entryPlaces,
  managesWindows,
  menuEntry,
  passwordStore,
  systemEntries,
  writesEntry,
} from './linux'

describe('passwordStore', () => {
  it('names the keyring where Chromium does not find it', () => {
    expect(passwordStore({ XDG_CURRENT_DESKTOP: 'Hyprland' }, [])).toBe('gnome-libsecret')
    expect(passwordStore({}, [])).toBe('gnome-libsecret')
  })
  it('leaves known desktops and the choice of a person alone', () => {
    expect(passwordStore({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, [])).toBeNull()
    expect(passwordStore({ XDG_CURRENT_DESKTOP: 'KDE' }, [])).toBeNull()
    expect(passwordStore({}, ['atrium', '--password-store=basic'])).toBeNull()
  })
})

it('leaves the title bar out only where the system manages the windows', () => {
  const on = (desktop?: string, platform = 'linux'): boolean =>
    managesWindows(platform, { XDG_CURRENT_DESKTOP: desktop })
  expect(on('Hyprland')).toBe(true)
  expect(on('sway:wlroots')).toBe(true)
  expect(on('ubuntu:GNOME')).toBe(false)
  expect(on('KDE')).toBe(false)
  expect(on()).toBe(false)
  expect(on('Hyprland', 'win32')).toBe(false)
})

describe('the menu entry of an AppImage', () => {
  const wanted = menuEntry('/home/a/My Apps/Atrium.AppImage', '/icons/atrium-app.png')

  it('starts the file and takes mail addresses', () => {
    expect(wanted).toContain('Exec="/home/a/My Apps/Atrium.AppImage" %U\n')
    expect(wanted).toContain('Icon=/icons/atrium-app.png\n')
    expect(wanted).toMatch(/^MimeType=image\/png;.*;x-scheme-handler\/mailto;$/m)
    expect(wanted).not.toContain('Autostart')
  })
  it('takes the same files as the .deb', () => {
    const config = readFileSync(resolve(__dirname, '../../../electron-builder.yml'), 'utf8')
    const deb = /^ {2}mimeTypes:\n((?: {4}- .+\n)+)/m.exec(config.replaceAll('\r', ''))?.[1]
    const types = deb?.trim().split(/\s*- /).filter(Boolean)
    expect(types?.length).toBeGreaterThan(0)
    expect(wanted).toContain(`MimeType=${types?.join(';')};x-scheme`)
  })
  it('is found in the menu like the .deb', () => {
    const config = readFileSync(resolve(__dirname, '../../../electron-builder.yml'), 'utf8')
    const linux = config.replaceAll('\r', '').split(/^linux:\n/m)[1] ?? ''
    const deb = (key: string): string | undefined =>
      new RegExp(`^ +${key}: (.+)$`, 'm').exec(linux)?.[1]
    expect(wanted).toContain(`\nComment=${deb('description')}\n`)
    expect(wanted).toContain(`\nCategories=${deb('category')};\n`)
    expect(wanted).toContain(`\nKeywords=${deb('Keywords')}\n`)
  })
  it('goes in the data folder of the user', () => {
    expect(entryPlaces({}, '/home/a').entry).toBe(
      '/home/a/.local/share/applications/atrium-app.desktop',
    )
    expect(entryPlaces({ XDG_DATA_HOME: '/data' }, '/home/a').icon).toBe(
      '/data/icons/hicolor/256x256/apps/atrium-app.png',
    )
    expect(entryPlaces({ XDG_DATA_HOME: 'data' }, '/home/a').entry).toMatch(/^\/home\/a/)
  })
  it('is written once, follows the file, and respects people', () => {
    const facts = { current: null, wanted, installed: false, madeBefore: false }
    expect(writesEntry(facts)).toBe(true)
    expect(writesEntry({ ...facts, madeBefore: true })).toBe(false)
    expect(writesEntry({ ...facts, installed: true })).toBe(false)
    expect(writesEntry({ ...facts, current: wanted })).toBe(false)
    expect(writesEntry({ ...facts, current: menuEntry('/old', '/i'), madeBefore: true })).toBe(true)
    expect(writesEntry({ ...facts, current: '[Desktop Entry]\nExec=mine' })).toBe(false)
  })
})

describe('the menu entry with an icon in other colours', () => {
  const original = '/icons/atrium-app.png'
  const own = '/home/a/.config/Atrium/app-icon/atrium-1.png'
  const system =
    '[Desktop Entry]\nName=Atrium\nExec=/opt/Atrium/atrium-app %U\nIcon=atrium-app\nStartupWMClass=atrium-app\n'
  const deb = { current: null, system, own, original }

  it('goes before the one of the .deb, and goes away with the colours', () => {
    const made = dressedEntry(deb)
    expect(made).toBe(
      '[Desktop Entry]\nName=Atrium\nExec=/opt/Atrium/atrium-app %U\n' +
        `Icon=${own}\nStartupWMClass=atrium-app\nTryExec=/opt/Atrium/atrium-app\nX-Atrium-Entry=Icon\n`,
    )
    expect(dressedEntry({ ...deb, current: made })).toBe(made)
    expect(dressedEntry({ ...deb, current: made, own: '/2.png' })).toContain('\nIcon=/2.png\n')
    expect(dressedEntry({ ...deb, current: made, own: null })).toBeNull()
  })
  it('leaves the other groups of an entry as they are', () => {
    const more = `${system}\n[Desktop Action new]\nName=New\nIcon=new\n`
    expect(dressedEntry({ ...deb, system: more })).toMatch(
      /X-Atrium-Entry=Icon\n\n\[Desktop Action new\]\nName=New\nIcon=new\n$/,
    )
  })
  it('changes only the icon of an AppImage, and back', () => {
    const image = menuEntry('/a/Atrium.AppImage', original)
    const made = dressedEntry({ current: image, system: null, own, original })
    expect(made).toContain(`\nIcon=${own}\n`)
    expect(made).toContain('Exec="/a/Atrium.AppImage" %U\n')
    const back = dressedEntry({ current: made, system: null, own: null, original })
    expect(back).toBe(image)
    // As it is written at the next start, so nothing changes then.
    expect(made).toBe(menuEntry('/a/Atrium.AppImage', own))
  })
  it('respects people', () => {
    const mine = '[Desktop Entry]\nExec=mine\nIcon=atrium-app\n'
    expect(dressedEntry({ ...deb, current: mine })).toBe(mine)
    // Thrown away, and there is no .deb.
    expect(dressedEntry({ ...deb, system: null })).toBeNull()
  })
  it('makes room for an AppImage when the .deb is gone', () => {
    const facts = { current: dressedEntry(deb), wanted: 'x', installed: false, madeBefore: true }
    expect(writesEntry(facts)).toBe(true)
    expect(writesEntry({ ...facts, installed: true })).toBe(false)
  })
  it('looks where packages put their entries', () => {
    expect(
      systemEntries({ XDG_DATA_DIRS: '/x:/usr/share:/home/a/.local/share' }, '/home/a'),
    ).toEqual(
      ['/x', '/usr/share', '/usr/local/share'].map((d) => `${d}/applications/atrium-app.desktop`),
    )
  })
})
