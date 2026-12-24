import { describe, expect, it } from 'vitest'
import type { Attachment } from '@/api/types'
import { comesWhenSeen, whyNotHere } from './missing'

const photo = (patch: Partial<Attachment>): Attachment => ({
  id: '',
  kind: 'image',
  mime: 'image/jpeg',
  name: 'image.jpg',
  url: '',
  ...patch,
})

describe('comesWhenSeen', () => {
  it('is for old photos, videos, stickers and voice messages', () => {
    expect(comesWhenSeen(photo({ state: 'on_demand' }))).toBe(true)
    expect(comesWhenSeen(photo({ state: 'on_demand', kind: 'sticker' }))).toBe(true)
    expect(comesWhenSeen(photo({ state: 'on_demand', kind: 'audio' }))).toBe(true)
    expect(comesWhenSeen(photo({ state: 'on_demand', kind: 'file' }))).toBe(false)
  })

  it('is for a file the phone has to be asked for', () => {
    const asked = photo({ state: 'on_demand', kind: 'file', retry_ref: 'ask-1' })
    expect(comesWhenSeen(asked)).toBe(true)
  })

  it('leaves large ones and those that failed for a click', () => {
    expect(comesWhenSeen(photo({ state: 'on_demand', size: 30_000_000 }))).toBe(false)
    expect(comesWhenSeen(photo({ state: 'failed' }))).toBe(false)
    expect(comesWhenSeen(photo({}))).toBe(false)
  })
})

describe('whyNotHere', () => {
  it('blames the phone only when the phone stayed silent', () => {
    expect(whyNotHere(photo({ state: 'failed', why: 'phone_silent' }))).toMatch(/Your phone/)
    expect(whyNotHere(photo({ state: 'failed' }))).toBe('This file could not be fetched')
  })
})
