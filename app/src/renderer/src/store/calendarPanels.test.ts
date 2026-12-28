import { expect, it, vi } from 'vitest'

const kept = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
})
const fresh = async () => {
  vi.resetModules()
  return (await import('./calendarPanels')).usePanels
}

it('keeps what is folded and hidden for the next time', async () => {
  const first = await fresh()
  expect(first.getState()).toMatchObject({ side: true, folded: [], hidden: [] })
  first.getState().setSide(false)
  first.getState().fold('c1', true)
  first.getState().fold('c2', true)
  first.getState().fold('c1', false)
  first.getState().hide('m1', true)
  expect((await fresh()).getState()).toMatchObject({ side: false, folded: ['c2'], hidden: ['m1'] })
})

it('starts again when what was kept is damaged', async () => {
  kept.set('atrium.calendar.panels', '{"folded":[1,"c1"],"hidden":"m1"}')
  expect((await fresh()).getState()).toMatchObject({ side: true, folded: ['c1'], hidden: [] })
  kept.set('atrium.calendar.panels', 'null')
  expect((await fresh()).getState()).toMatchObject({ side: true, folded: [], hidden: [] })
})

it('forgets the oldest hidden requests', async () => {
  kept.clear()
  const panels = await fresh()
  for (let n = 0; n < 205; n += 1) panels.getState().hide(`m${n}`, true)
  expect(panels.getState().hidden).toHaveLength(200)
  expect(panels.getState().hidden[0]).toBe('m5')
})
