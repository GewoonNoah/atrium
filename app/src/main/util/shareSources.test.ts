import { expect, it } from 'vitest'
import { sourcesOf, systemAsks } from './shareSources'

it('leaves the choice to the system where that has a list', () => {
  const wayland = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1' }
  expect(systemAsks('linux', '6.1', wayland)).toBe(true)
  expect(systemAsks('linux', '6.1', { XDG_SESSION_TYPE: 'x11' })).toBe(false)
  expect(systemAsks('darwin', '24.1.0', {})).toBe(true)
  expect(systemAsks('darwin', '23.6.0', {})).toBe(false)
  expect(systemAsks('win32', '10.0.26100', {})).toBe(false)
})

it('lists screens first, and only windows with a name', () => {
  const thumbnail = { isEmpty: () => false, toDataURL: () => 'data:x' }
  const none = { isEmpty: () => true, toDataURL: () => 'data:' }
  expect(
    sourcesOf([
      { id: 'window:1:0', name: 'Notes', thumbnail: none },
      { id: 'window:2:0', name: ' ', thumbnail },
      { id: 'screen:0:0', name: 'Entire Screen', thumbnail },
    ]),
  ).toEqual([
    { id: 'screen:0:0', kind: 'screen', name: 'Entire Screen', picture: 'data:x' },
    { id: 'window:1:0', kind: 'window', name: 'Notes', picture: '' },
  ])
})
