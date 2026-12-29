import { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { Toast, Toasts } from './Toast'

const html = (props: ComponentProps<typeof Toast>): string =>
  renderToStaticMarkup(createElement(Toast, props))
const onClose = vi.fn()
const run = vi.fn()

it('shows one sentence, with a button only when there is something to do', () => {
  expect(html({ look: 'line', text: 'Sent', onClose })).not.toContain('toast-do')
  const undo = html({ look: 'line', text: 'Archived', action: { label: 'Undo', run }, onClose })
  expect(undo).toContain('>Undo</button>')
  expect(html({ look: 'line', text: 'No', tone: 'error', onClose })).toContain('toast-line error')
  // Never only by its colour.
  const icon = (tone: 'info' | 'done' | 'undo' | 'error'): string | undefined =>
    /<svg.*?<\/svg>/.exec(html({ look: 'line', text: '', tone, onClose }))?.[0]
  expect(new Set([icon('info'), icon('done'), icon('undo'), icon('error')]).size).toBe(4)
})

it('opens a message as a whole and lets you put it away', () => {
  const out = html({
    look: 'arrival',
    picture: null,
    title: 'Sam',
    text: 'Hi',
    onOpen: run,
    onClose,
  })
  expect(out).toContain('class="toast-open"')
  expect(out).toContain('aria-label="Dismiss"')
})

it('blocks both answers of a card while it is busy', () => {
  const card = {
    look: 'card',
    picture: null,
    title: 'New',
    text: null,
    action: { label: 'Update now', run },
    onClose,
  } as const
  expect(html(card)).not.toContain('disabled')
  expect(html({ ...card, busy: true }).match(/disabled=""/g)).toHaveLength(2)
})

it('keeps its live region on the page without toasts', () => {
  expect(renderToStaticMarkup(createElement(Toasts, { look: 'line', children: null }))).toBe(
    '<div class="toasts toasts-line" role="status" aria-live="polite"></div>',
  )
})
