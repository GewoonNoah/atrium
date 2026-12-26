import { expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({
  created: [] as ((event: unknown, win: unknown) => void)[],
  open: [] as unknown[],
}))
vi.mock('electron', () => ({
  app: {
    on: (_name: string, listener: (event: unknown, win: unknown) => void) =>
      electron.created.push(listener),
  },
  BrowserWindow: { getAllWindows: () => electron.open },
  nativeTheme: {},
  nativeImage: {},
  screen: {},
  shell: {},
}))
vi.mock('./assets', () => ({ loadImage: () => undefined }))
const { Windows, windowColors } = await import('./windows')

it('keeps every window out of screenshots, also a document', () => {
  const windows = new Windows({
    devUrl: null,
    stateFile: '',
    keepRunning: () => false,
    isQuitting: () => false,
    onSessionEnd: () => undefined,
  })
  const open = (): { setContentProtection: ReturnType<typeof vi.fn> } => {
    const win = { setContentProtection: vi.fn() }
    electron.open.push(win)
    for (const listener of electron.created) listener({}, win)
    return win
  }
  const before = open()
  expect(before.setContentProtection).not.toHaveBeenCalled()
  windows.hideFromCapture(true)
  expect(before.setContentProtection).toHaveBeenLastCalledWith(true)
  expect(open().setContentProtection).toHaveBeenLastCalledWith(true)
  windows.hideFromCapture(false)
  expect(before.setContentProtection).toHaveBeenLastCalledWith(false)
})

it('takes only real colours for the window', () => {
  const colors = { page: '#10203a', bar: '#0c1830', symbols: '#C4C4C4' }
  expect(windowColors(colors)).toEqual(colors)
  for (const bad of [null, 'x', {}, { ...colors, bar: 'red' }, { ...colors, page: 5 }])
    expect(windowColors(bad)).toBeNull()
})
