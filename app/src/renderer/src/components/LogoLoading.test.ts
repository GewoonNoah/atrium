import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { LogoLoading } from './LogoLoading'

it('draws the same shapes and colours as the logo', () => {
  const logo = readFileSync(join(import.meta.dirname, 'atrium.svg'), 'utf8')
  const html = renderToStaticMarkup(createElement(LogoLoading))
  const shapes = [...logo.matchAll(/ d="([^"]+)"/g)].map((m) => m[1])
  const colours = [...logo.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1])
  expect(shapes).toHaveLength(2)
  for (const d of shapes) expect(html).toContain(`d="${d}"`)
  expect([...html.matchAll(/stop-color="([^"]+)"/g)].map((m) => m[1])).toEqual(colours)
})
