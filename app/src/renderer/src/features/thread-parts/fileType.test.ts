import { describe, expect, it } from 'vitest'
import { fileFacts, fileType, isHeic, isLottie, splitName } from './fileType'
import { createPending } from './pending'

const file = (name: string, mime = '') => ({ name, mime })

describe('fileType', () => {
  it('knows a type by its name, or by its type when there is no name', () => {
    expect(fileType(file('a.pdf'))).toEqual({ label: 'PDF', tone: 'pdf' })
    expect(fileType(file('a.DOCX'))?.label).toBe('DOC')
    expect(fileType(file('', 'application/pdf'))?.label).toBe('PDF')
    const sheet = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    expect(fileType(file('', sheet))?.label).toBe('XLS')
    const slides = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    expect(fileType(file('', slides))?.label).toBe('PPT')
    expect(fileType(file('x.pages', 'application/zip'))).toEqual({ label: 'PAGE', tone: 'other' })
    expect(fileType(file(''))).toBeNull()
  })

  it('says what it is, how many pages and how large', () => {
    const a = { id: '', kind: 'file' as const, url: '', ...file('a.pdf'), size: 245_760 }
    expect(fileFacts({ ...a, pages: 12 })).toEqual(['PDF', '12 pages', '240 kB'])
    expect(fileFacts({ ...a, pages: 1 })[1]).toBe('1 page')
  })

  it('keeps the end of a long name apart', () => {
    expect(splitName('short.pdf')).toEqual(['short.pdf', ''])
    expect(splitName('a very long name of a report 2026.pdf')).toEqual([
      'a very long name of a repor',
      't 2026.pdf',
    ])
  })

  it('knows the formats that cannot be shown', () => {
    expect(isHeic(file('IMG.HEIC'))).toBe(true)
    expect(isLottie({ mime: 'video/lottie+json' })).toBe(true)
  })
})

describe('createPending', () => {
  it('acts once on what was pressed, and not after it failed', () => {
    const pending = createPending()
    expect(pending.take()).toBe(false)
    pending.press()
    expect(pending.take()).toBe(true)
    expect(pending.take()).toBe(false)
    pending.press()
    pending.drop()
    expect(pending.take()).toBe(false)
  })
})
