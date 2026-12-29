import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { icoOf, packPictures, parsePictures } from './iconPictures'

const file = (name: string): Buffer => readFileSync(join(__dirname, '../../../resources', name))
const url = (png: Buffer): string => `data:image/png;base64,${png.toString('base64')}`
const small = file('tray.png')
const large = file('icon.png')

it('takes pictures of the size they say, and gives them back', () => {
  const raw = { 16: url(small), 256: url(large) }
  const pictures = parsePictures(raw)
  expect(pictures?.[256]?.equals(large)).toBe(true)
  expect(packPictures(pictures ?? {})).toEqual(raw)
})

it('refuses everything else', () => {
  const bad = [
    null,
    'x',
    {},
    { 17: url(small) },
    { 32: url(small) },
    { 16: 'https://example.com/a.png' },
    { 16: 'data:image/png;base64,AAAA' },
    { 16: url(small), 32: 5 },
  ]
  for (const raw of bad) expect(parsePictures(raw)).toBeNull()
})

it('makes a Windows icon with every size up to 256', () => {
  const ico = icoOf({ 16: small, 256: large, 512: large })
  expect(ico.readUInt16LE(4)).toBe(2)
  expect([ico.readUInt8(6), ico.readUInt8(22)]).toEqual([16, 0])
  expect(ico.subarray(ico.readUInt32LE(18)).subarray(0, small.length).equals(small)).toBe(true)
  expect(ico.subarray(ico.readUInt32LE(34)).equals(large)).toBe(true)
})
