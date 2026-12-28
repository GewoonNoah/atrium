import { expect, it } from 'vitest'
import { watchAway } from './away'

it('knows that everybody left once the computer tells for how long', () => {
  let idle = 0
  const away = watchAway(() => idle, {})
  expect(away()).toBeNull()
  idle = 20
  expect(away()).toBe(false)
  idle = 300
  expect(away()).toBe(true)
  idle = 0
  expect(away()).toBe(false)
})

it('believes a Wayland desktop and nothing else there', () => {
  let tell = (_: boolean | null): void => undefined
  const env = { WAYLAND_DISPLAY: '/run/way' }
  const away = watchAway(
    () => 900,
    env,
    (path, _after, next) => {
      expect(path).toBe('/run/way')
      tell = next
      return () => undefined
    },
  )
  expect(away()).toBeNull()
  tell(false)
  expect(away()).toBe(false)
  tell(true)
  expect(away()).toBe(true)
  tell(null)
  expect(away()).toBeNull()
})
