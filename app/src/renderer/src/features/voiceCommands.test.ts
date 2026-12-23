import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'

const storage = { getItem: () => null, setItem: () => undefined }
vi.stubGlobal('location', { search: '' })
vi.stubGlobal('localStorage', storage)
const matchMedia = () => ({ matches: false, addEventListener: () => undefined })
vi.stubGlobal('window', { location: { search: '' }, localStorage: storage, matchMedia })
const { useStore } = await import('@/store')
const { voiceCommands } = await import('./voiceCommands')

it('has every command that the core has words for', () => {
  const source = readFileSync(resolve('../core/internal/handsfree/control.go'), 'utf8')
  const table = /const windowWords = `([^`]+)`/.exec(source)?.[1] ?? ''
  const wanted = table
    .trim()
    .split('\n')
    .map((line) => line.split('=')[0]!)
  expect(wanted.length).toBeGreaterThan(50)
  const s = useStore.getState()
  const box = { id: 'b1', name: 'Werk', email: 'werk@example.com' }
  const mail = { ...s.mail, boxes: [box as unknown as (typeof s.mail.boxes)[number]] }
  const ids = voiceCommands({ ...s, mail }).map((c) => c.id)
  // Only with a chat open.
  expect(wanted.filter((id) => !ids.includes(id))).toEqual(['window'])
  expect(new Set(ids).size).toBe(ids.length)
  expect(ids).toContain('mailbox-b1')
})

it('leaves out what works as a switch or asks for a yes by mouse', () => {
  const ids = voiceCommands(useStore.getState()).map((c) => c.id)
  for (const id of ['theme', 'mail', 'focus', 'read-all']) expect(ids).not.toContain(id)
})
