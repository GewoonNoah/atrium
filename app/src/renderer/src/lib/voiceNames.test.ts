import { beforeEach, expect, it, vi } from 'vitest'

const voiceNames = vi.fn(async () => ({ names: ['Sanne', 'Tjeerd', 'Noah'], share: false }))
vi.mock('@/api/session', () => ({ getClient: () => ({ voiceNames }) }))

const { forgetNames, isNameList, namesForService, namesHere, readNames } =
  await import('./voiceNames')

beforeEach(() => {
  forgetNames()
  voiceNames.mockClear()
})

it('gives names to a service only when the person wants that', async () => {
  await readNames()
  expect(namesHere()).toEqual(['Sanne', 'Tjeerd', 'Noah'])
  expect(namesForService()).toEqual([])

  forgetNames()
  voiceNames.mockResolvedValueOnce({ names: Array<string>(80).fill('Sanne'), share: true })
  await readNames()
  expect(namesForService()).toHaveLength(50)
})

it('reads them once a minute, and again after it went wrong', async () => {
  voiceNames.mockRejectedValueOnce(new Error('x'))
  await readNames()
  await readNames()
  await readNames()
  expect(voiceNames).toHaveBeenCalledTimes(2)
})

it('knows a list of names from something that was said', () => {
  const names = ['Sanne', 'Tjeerd', 'Noah']
  expect(isNameList('Noah, Tjeerd, Sanne.', names)).toBe(true)
  expect(isNameList('Sanne', names)).toBe(false)
  expect(isNameList('Stuur Sanne, Tjeerd, en Noah een appje', names)).toBe(false)
})
