import { expect, it } from 'vitest'
import { shortcutIcon } from './shortcuts'

const exe = 'C:\\Users\\x\\AppData\\Local\\Programs\\Atrium\\Atrium.exe'
const dir = 'C:\\Users\\x\\AppData\\Roaming\\Atrium\\app-icon'
const own = `${dir}\\atrium-1.ico`
const next = `${dir}\\atrium-2.ico`

it('gives a shortcut to Atrium the icon that was chosen', () => {
  for (const icon of [undefined, '', exe, exe.toUpperCase(), own])
    expect(shortcutIcon({ target: exe, icon }, exe, dir, next)).toEqual({
      icon: next,
      iconIndex: 0,
    })
  expect(shortcutIcon({ target: exe, icon: next }, exe, dir, next)).toBeNull()
})

it('puts back the icon of Atrium', () => {
  expect(shortcutIcon({ target: exe, icon: own }, exe, dir, null)).toEqual({
    icon: exe,
    iconIndex: 0,
  })
  expect(shortcutIcon({ target: exe, icon: exe }, exe, dir, null)).toBeNull()
})

it('leaves other programs, and an icon that somebody chose in Windows', () => {
  expect(shortcutIcon({ target: 'C:\\other.exe' }, exe, dir, next)).toBeNull()
  expect(shortcutIcon({ target: '' }, exe, dir, next)).toBeNull()
  expect(shortcutIcon({ target: exe, icon: 'C:\\mine.ico' }, exe, dir, next)).toBeNull()
})
