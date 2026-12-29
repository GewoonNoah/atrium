import { describe, expect, it } from 'vitest'
import { fullLinks, linkify } from './links'

const links = (text: string): string[] =>
  linkify(text).flatMap((part) => (part.type === 'link' ? [part.href] : []))

describe('linkify', () => {
  it.each([
    ['atrium.infaris.app', 'https://atrium.infaris.app'],
    ['Kijk op Infaris.nl.', 'https://Infaris.nl'],
    ['(example.co.uk/a?b=c#d)', 'https://example.co.uk/a?b=c#d'],
    ['link:example.dev:8080/x', 'https://example.dev:8080/x'],
    ['Ken je example.com?', 'https://example.com'],
    ['https://example.zip/a, ja', 'https://example.zip/a'],
    ['HTTP://example.com', 'HTTP://example.com'],
    ['www.example.museum', 'https://www.example.museum'],
    ['(https://example.com/a_(b)).', 'https://example.com/a_(b)'],
    ['Zie <https://example.com/a> daar', 'https://example.com/a'],
    ['“https://example.com”', 'https://example.com'],
    ['[https://example.com/?a[]=1]', 'https://example.com/?a[]=1'],
    ['wa.me/123', 'https://wa.me/123'],
    ['medium.com/@someone', 'https://medium.com/@someone'],
    ['m\u00fcller.de', 'https://m\u00fcller.de'],
  ])('makes a link in %s', (text, href) => {
    expect(links(text)).toEqual([href])
  })

  it.each([
    'jan.nl@example.com',
    'jan@example.com',
    'jan.com+news@example.com',
    'README.md',
    'run.sh',
    'look.at this',
    'user.email',
    'ASP.NET',
    'Node.js',
    'ok.dan gaan we',
    'example.company',
    'src/example.com',
    '1.50',
    'b.v.',
  ])('leaves %s alone', (text) => {
    expect(links(text)).toEqual([])
  })

  it('keeps all the text', () => {
    const text = 'Zie a.nl, b.app/x) en jan@c.com: https://d.nl!'
    expect(
      linkify(text)
        .map((part) => part.value)
        .join(''),
    ).toBe(text)
    expect(links(text)).toEqual(['https://a.nl', 'https://b.app/x', 'https://d.nl'])
  })

  it('is quick with a long text', () => {
    const start = performance.now()
    for (const part of ['a', 'a-', 'a.', 'a.com.', 'a.nl@']) linkify(part.repeat(20_000))
    linkify(`https://a.nl/${')'.repeat(100_000)}`)
    expect(performance.now() - start).toBeLessThan(1000)
  })
})

it('fullLinks has only the links that are written in full', () => {
  expect(fullLinks('a.nl www.b.nl https://c.nl')).toEqual(['https://www.b.nl', 'https://c.nl'])
})
