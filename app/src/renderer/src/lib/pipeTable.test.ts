import { describe, expect, it } from 'vitest'
import { pipeTables, type Piece } from './pipeTable'

const end = { end: true } as const
const text = (value: string): Piece<string> => ({ text: value })

describe('pipeTables', () => {
  it('makes a table of lines with bars', () => {
    expect(
      pipeTables([
        text('Update:'),
        end,
        text('| Package | From |'),
        end,
        text('| ------- | :--: |'),
        end,
        text('| react | 19.3.0 |'),
        end,
        text('Done'),
      ]),
    ).toEqual([
      text('Update:'),
      {
        table: {
          head: [[text(' Package ')], [text(' From ')]],
          rows: [[[text(' react ')], [text(' 19.3.0 ')]]],
        },
      },
      text('Done'),
    ])
  })

  it('keeps links in a cell and fills up a short row', () => {
    const [found] = pipeTables<string>([
      text('| A | B |\n| - | - |\n| '),
      { node: 'link' },
      text(' |\n| a \\| b | c | too many |'),
    ])
    expect(found).toEqual({
      table: {
        head: [[text(' A ')], [text(' B ')]],
        rows: [
          [[{ node: 'link' }], []],
          [[text(' a | b ')], [text(' c ')]],
        ],
      },
    })
  })

  it('leaves other lines with bars alone', () => {
    for (const pieces of [
      [text('one | two'), end, text('three')],
      [text('| only a row |')],
      [text('a | b'), end, text('---'), end, text('c')],
    ])
      expect(pipeTables(pieces)).toBe(pieces)
  })
})
