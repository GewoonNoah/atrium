import { describe, expect, it } from 'vitest'
import type { Attachment } from '@/api/types'
import { comesWhenSeen } from './missing'

const photo = (patch: Partial<Attachment>): Attachment => ({
  id: '',
  kind: 'image',
  mime: 'image/jpeg',
  name: 'image.jpg',
  url: '',
  ...patch,
})

describe('comesWhenSeen', () => {
  it('is for old photos, videos and stickers', () => {
    expect(comesWhenSeen(photo({ state: 'on_demand' }))).toBe(true)
    expect(comesWhenSeen(photo({ state: 'on_demand', kind: 'sticker' }))).toBe(true)
    expect(comesWhenSeen(photo({ state: 'on_demand', kind: 'file' }))).toBe(false)
  })

  it('leaves large ones and those that failed for a click', () => {
    expect(comesWhenSeen(photo({ state: 'on_demand', size: 30_000_000 }))).toBe(false)
    expect(comesWhenSeen(photo({ state: 'failed' }))).toBe(false)
    expect(comesWhenSeen(photo({}))).toBe(false)
  })
})
