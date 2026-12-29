import { describe, expect, it } from 'vitest'
import { entriesOf, openZip, utf8 } from '@shared/office/zip'
import { crc32, namesInZip, zipOf } from './zip'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('zipOf', () => {
  it('makes a zip that can be read again', async () => {
    const blob = zipOf([
      { name: 'Offerte.pdf', data: bytes('one') },
      { name: 'Übersicht €.txt', data: bytes('') },
      { name: 'offerte.pdf', data: bytes('three') },
    ])
    const data = new Uint8Array(await blob.arrayBuffer())
    expect([...entriesOf(data).keys()]).toEqual([
      'Offerte.pdf',
      'Übersicht €.txt',
      'offerte (2).pdf',
    ])
    const read = openZip(data, () => {
      throw new Error('nothing is packed')
    })
    expect(utf8(read('Offerte.pdf')!)).toBe('one')
    expect(utf8(read('offerte (2).pdf')!)).toBe('three')
    expect(read('Übersicht €.txt')).toHaveLength(0)
  })
  it('counts the check of a file as others do', () => {
    expect(crc32(bytes('123456789'))).toBe(0xcbf43926)
  })
})

describe('namesInZip', () => {
  it('stays inside the folder where it is unpacked', () => {
    expect(namesInZip(['../../.bashrc', 'C:\\Windows\\a.exe', '..', '', 'a\u202Egpj.exe'])).toEqual(
      ['bashrc', 'C Windows a.exe', 'file', 'file (2)', 'agpj.exe'],
    )
  })
  it('gives every file a name of its own and keeps the ending', () => {
    expect(namesInZip(['a.jpg', 'A.jpg', 'a (2).jpg', 'a.jpg'])).toEqual([
      'a.jpg',
      'A (2).jpg',
      'a (2) (2).jpg',
      'a (3).jpg',
    ])
    expect(namesInZip([`${'x'.repeat(300)}.pdf`])[0]).toBe(`${'x'.repeat(100)}.pdf`)
  })
})
