import { describe, expect, it } from 'vitest'
import { oneLine, oneLineText } from './oneLine'

describe('oneLine', () => {
  it('shows bold in bold and a link as its name', () => {
    expect(
      oneLine(
        '✅ **guard → dev** deploy **success**\n• commit: `10a08fe`\n• [run](https://example.com/a_(b)?x=1&amp;y=2) · done',
      ),
    ).toEqual([
      { text: '✅ ' },
      { text: 'guard → dev', bold: true },
      { text: ' deploy ' },
      { text: 'success', bold: true },
      { text: ' • commit: 10a08fe • run · done' },
    ])
  })

  it('reads the card of a bot', () => {
    expect(
      oneLine(
        'By [Sanne](https://example.com)\n\n> **[#7 fix [ui]: it](https://example.com/7)**\n> \n> | Name | To |\n> | --- | --- |\n> | react | 19 |\n> ***Status***\n> Queued***Commit***\n> [`e5ba5cb`](<https://example.com/c>)',
      ),
    ).toEqual([
      { text: 'By Sanne ' },
      { text: '#7 fix [ui]: it', bold: true },
      { text: ' Name · To react · 19 ' },
      { text: 'Status', bold: true },
      { text: ' Queued ' },
      { text: 'Commit', bold: true },
      { text: ' e5ba5cb' },
    ])
  })

  it('leaves signs alone that are no formatting', () => {
    for (const text of [
      '2*3*4 = 24',
      'a ** b ** c',
      'snake_case_name and __init__',
      'array[0](x)',
      '#1 and - 5',
      '~5 minutes',
    ])
      expect(oneLine(text)).toEqual([{ text }])
  })

  it('takes away the other signs', () => {
    expect(oneLineText('# Plan\n* _maybe_ ~~no~~\n```bash\nnpm test\n```\n> *yes*')).toBe(
      'Plan • maybe no npm test yes',
    )
    expect(oneLineText('')).toBe('')
  })
})
