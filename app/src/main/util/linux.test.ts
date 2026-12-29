import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { entryPlaces, managesWindows, menuEntry, passwordStore, writesEntry } from './linux'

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
