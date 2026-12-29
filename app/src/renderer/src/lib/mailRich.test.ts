import { describe, expect, it } from 'vitest'
import { draftHtml, quoteHtml, signatureHtml, textToHtml } from './mailRich'

describe('a mail with formatting', () => {
  it('keeps the lines of a text and cannot become markup', () => {
    expect(textToHtml('Hi <b>\n\nsee https://x.nl/a?b=1&c=2.')).toBe(
      '<div>Hi &lt;b&gt;</div><div><br></div><div>see <a href="https://x.nl/a?b=1&amp;c=2">https://x.nl/a?b=1&amp;c=2</a>.</div>',
    )
  })

  it('makes quotes, also in each other', () => {
    const html = textToHtml('On Monday Ann wrote:\n> Hello\n>> Older\n>\nEnd')
    expect(html.match(/<blockquote/g)).toHaveLength(2)
    expect(html).toMatch(/<\/blockquote><div>End<\/div>$/)
  })

  it('marks the signature and the old mail', () => {
    const text = 'Hi\n\nKind regards,\nAlex\n\nOn Monday, Ann wrote:\n> Hello\n'
    const html = draftHtml(text, 'Kind regards,\nAlex', '<p><b>Alex</b></p>')
    expect(html).toContain(
      '<div>Hi</div><div><br></div><div id="Signature"><p><b>Alex</b></p></div>',
    )
    expect(html).toContain('<div id="atrium-quote"><div>On Monday, Ann wrote:</div><blockquote')
  })

  it('leaves out a signature that somebody took away', () => {
    expect(draftHtml('Hi', 'Alex', '<b>Alex</b>')).toBe('<div>Hi</div>')
  })

  it('shows the old mail as it was', () => {
    expect(quoteHtml('\n\nOn Monday, Ann wrote:\n> Hello', '<p>Hello</p>')).toMatch(
      /^<div>On Monday, Ann wrote:<\/div><blockquote style="[^"]+"><p>Hello<\/p><\/blockquote>$/,
    )
    const forward = '---------- Forwarded message ----------\nFrom: Ann\n\nHello\n> older'
    expect(quoteHtml(forward, '<p>Hello</p>')).toMatch(
      /From: Ann<\/div><div><br><\/div><p>Hello<\/p>$/,
    )
  })

  it('shows the picture of a signature', () => {
    const picture = { name: 'Logo "x"', type: 'image/png', width: 120, data: 'AAAA' }
    expect(signatureHtml({ text: 'Alex', picture })).toContain(
      '<img src="data:image/png;base64,AAAA" alt="Logo &quot;x&quot;" width="120"',
    )
    expect(signatureHtml({ text: 'Alex', formatted: true, html: '<b>Alex</b>' })).toBe(
      '<b>Alex</b>',
    )
  })

  it('makes a link of an address without https://', () => {
    expect(textToHtml('see infaris.app/a_(b).')).toBe(
      '<div>see <a href="https://infaris.app/a_(b)">infaris.app/a_(b)</a>.</div>',
    )
  })
})
