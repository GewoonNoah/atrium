import { expect, it, vi } from 'vitest'
import type { AtriumBridge } from '@shared/ipc'

vi.stubGlobal('window', {})
const { paneBridge } = await import('./paneBridge')

const frame = (): DOMRect => ({ x: 500, y: 68 }) as DOMRect

function pane(up: Partial<AtriumBridge>, around = {}) {
  const page = new EventTarget() as Window
  return { page, bridge: paneBridge(up as AtriumBridge, page, frame, around) }
}

it('stops listening in the window when the pane goes', () => {
  const stop = vi.fn()
  const { page, bridge } = pane({ onCoreStatus: () => stop })
  const listened = bridge.onCoreStatus(() => undefined)
  page.dispatchEvent(new Event('pagehide'))
  expect(stop).toHaveBeenCalledTimes(1)
  listened()
  expect(stop).toHaveBeenCalledTimes(1)
})

it('puts the page of a mailbox where the pane is, and leaves that of another pane alone', () => {
  const up = { mailWebShow: vi.fn(), mailWebHide: vi.fn() }
  const around = {}
  const [left, right] = [pane(up, around), pane(up, around)]
  left.bridge.mailWebShow('b', { x: 10, y: 20, width: 300, height: 200 })
  expect(up.mailWebShow).toHaveBeenCalledWith('b', { x: 510, y: 88, width: 300, height: 200 })
  right.bridge.mailWebShow('b', { x: 0, y: 0, width: 300, height: 200 })
  left.bridge.mailWebHide()
  expect(up.mailWebHide).not.toHaveBeenCalled()
  right.page.dispatchEvent(new Event('pagehide'))
  expect(up.mailWebHide).toHaveBeenCalledTimes(1)
})

it('leaves what is about the whole window to its page', () => {
  const setBadgeCount = vi.fn()
  const { bridge } = pane({ setBadgeCount })
  bridge.setBadgeCount(3)
  expect(setBadgeCount).not.toHaveBeenCalled()
})
