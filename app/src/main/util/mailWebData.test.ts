import { describe, expect, it } from 'vitest'
import { MailData, isWhole, parseTalk, wholeOf } from './mailWebData'
import type { MailRow } from './mailWebRead'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const time = (n: number): number => NOW - n * 3600_000

const data = (n: number, more: object = {}): object => ({
  ...{ key: `k${n}`, names: [`Sender ${n}`] },
  last: { name: `Sender ${n}`, email: `s${n}@example.com` },
  ...{ subject: `Subject ${n}`, snippet: `First words of mail ${n}`, unread: 0, files: false },
  date: new Date(time(n)).toISOString(),
  ...more,
})
const row = (n: number, more: Partial<MailRow> = {}): MailRow => ({
  ...{ key: `k${n}`, from: `Sender ${n}`, subject: `Subject ${n}` },
  ...{ snippet: `First words of mail ${n}`, date_text: '', date: time(n) - 27_000, unread: false },
  ...more,
})
const numbers = (from: number, to: number): number[] =>
  Array.from({ length: to - from }, (_, i) => from + i)
/** Rows `from` up to `to` of a list, as Outlook sends them. */
const packet = (from: number, to: number, total: number, more: object = {}): object => ({
  ...{ folder: 'f', end: to, total, at: NOW, rows: numbers(from, to).map((n) => data(n)) },
  ...more,
})
const loaded = (...packets: object[]): MailData => {
  const out = new MailData()
  out.take(packets)
  return out
}
const keysOf = (list: { rows: MailRow[] } | null): string[] | undefined =>
  list?.rows.map((r) => r.key)
const keys = (from: number, to: number): string[] => numbers(from, to).map((n) => `k${n}`)

describe('a list that Outlook loaded', () => {
  it('goes on where the page stops', () => {
    const list = loaded(packet(0, 25, 90), packet(24, 74, 90)).listOf([row(3), row(4)], NOW)
    expect(keysOf(list)).toEqual(keys(0, 74))
    expect(list?.total).toBe(90)
    expect(list?.rows[70]).toMatchObject({
      ...{ from: 'Sender 70 <s70@example.com>', date: time(70), files: false },
    })
  })
  it('is the one in view, not another that was loaded ahead', () => {
    const other = numbers(500, 510).map((n) => data(n))
    const known = loaded(packet(0, 25, 25), packet(0, 10, 10, { folder: 'g', rows: other }))
    expect(known.listOf([row(0), row(1)], NOW)?.total).toBe(25)
    expect(known.listOf([row(500), row(501)], NOW)?.total).toBe(10)
  })
  it('keeps the two parts of an inbox apart', () => {
    const other = numbers(500, 525).map((n) => data(n))
    const known = loaded(packet(0, 25, 60), packet(0, 25, 40, { rows: other }), packet(24, 60, 60))
    expect(keysOf(known.listOf([row(0)], NOW))).toEqual(keys(0, 60))
    expect(keysOf(known.listOf([row(500)], NOW))).toEqual(keys(500, 525))
  })
  it('starts again when something in it changed', () => {
    const known = loaded(packet(0, 25, 60), packet(24, 60, 60))
    known.take([packet(0, 25, 60)])
    expect(known.listOf([row(0)], NOW)?.rows).toHaveLength(60)
    const rows = [data(99), ...numbers(0, 24).map((n) => data(n))]
    known.take([packet(0, 25, 61, { rows })])
    expect(keysOf(known.listOf([row(99), row(0)], NOW))).toEqual(['k99', ...keys(0, 24)])
  })
  it('says nothing when the page shows something else', () => {
    const known = loaded(packet(0, 25, 25))
    expect(known.listOf([], NOW)).toBeNull()
    // k1 is gone in the page.
    expect(known.listOf([row(0), row(2)], NOW)).toBeNull()
    expect(known.listOf([row(0), row(77)], NOW)).toBeNull()
    expect(known.listOf([row(0)], NOW + 1)).toBeNull()
    // Sent mail: the page shows who got it.
    expect(known.listOf([row(0, { from: 'Jan' }), row(1, { from: 'Piet' })], NOW)).toBeNull()
  })
  it('leaves out a part that does not fit', () => {
    const known = loaded(packet(0, 25, 90), packet(40, 90, 90))
    expect(known.listOf([row(0)], NOW)?.rows).toHaveLength(25)
  })
  it('follows what Atrium did itself', () => {
    const known = loaded(packet(0, 5, 5))
    known.forget('k3')
    known.mark('k1', { unread: true })
    const list = known.listOf([row(0), row(1), row(2), row(4)], NOW)
    expect(keysOf(list)).toEqual(['k0', 'k1', 'k2', 'k4'])
    expect(list?.total).toBe(4)
    expect(list?.rows[1]?.unread).toBe(true)
  })
  it('knows flags, but the page knows them first', () => {
    const rows = [data(0, { starred: true }), data(1, { starred: 'yes' })]
    const known = loaded(packet(0, 2, 2, { rows }))
    expect(known.listOf([row(0), row(1)], NOW)?.rows.map((r) => r.starred)).toEqual([
      true,
      undefined,
    ])
    expect(known.exact(row(0)).starred).toBe(true)
    expect(known.exact(row(0, { starred: false })).starred).toBe(false)
    known.mark('k0', { starred: false })
    expect(known.exact(row(0)).starred).toBe(false)
  })
  it('takes nothing that makes no sense', () => {
    const odd = [null, 5, {}, { ...packet(0, 5, 5), folder: 3 }, packet(0, 5, 3)]
    const broken = packet(0, 2, 2, { rows: [data(0), data(1, { date: 'soon' })] })
    const known = loaded(...(odd as object[]), broken)
    expect(known.listOf([row(0)], NOW)).toBeNull()
    known.take('nothing')
    expect(known.exact(row(0))).toEqual(row(0))
  })
})

describe('a row of the page', () => {
  it('gets the address, the exact time and whether there are files', () => {
    const known = loaded(packet(0, 1, 1, { rows: [data(0, { files: true, unread: 1 })] }))
    // Read or not is what the page says.
    expect(known.exact(row(0))).toEqual({
      ...row(0),
      ...{ from: 'Sender 0 <s0@example.com>', date: time(0), files: true },
    })
  })
  it('stays as it is when there is something newer in the conversation', () => {
    const known = loaded(packet(0, 1, 1))
    const answered = row(0, { snippet: 'A new answer' })
    expect(known.exact(answered)).toEqual(answered)
    const later = row(0, { date: time(0) + 3 * 24 * 3600_000 })
    expect(known.exact(later)).toEqual(later)
  })
  it('never gives somebody the address of another', () => {
    const rows = [data(0, { names: ['Anna'], last: { name: 'Me', email: 'me@example.com' } })]
    const known = loaded(packet(0, 1, 1, { rows }))
    expect(known.exact(row(0, { from: 'Anna' })).from).toBe('Anna')
    expect(known.exact(row(0, { from: 'Jan' })).from).toBe('Jan')
  })
})

describe('a conversation that Outlook loaded', () => {
  const item = (n: number, more: object = {}): object => ({
    ...{ id: `i${n}`, from: { name: `Sender ${n}`, email: `s${n}@example.com` } },
    ...{ to: [{ name: 'Me', email: 'me@example.com' }, {}], cc: null },
    ...{ date: new Date(time(n)).toISOString(), subject: `Subject ${n}`, snippet: `Words ${n}` },
    ...{ html: `<html><p>Mail ${n}</p></html>`, draft: false, unread: false, attached: true },
    ...{ files: [], ...more },
  })
  const talk = (...items: unknown[]): ReturnType<typeof parseTalk> => parseTalk({ at: NOW, items })
  const partsOf = (...items: unknown[]): NonNullable<ReturnType<typeof parseTalk>>['parts'] =>
    talk(...items)?.parts ?? []

  it('goes from the oldest to the newest', () => {
    const parts = partsOf(item(1), item(5), item(3))
    expect(parts.map((part) => part.id)).toEqual(['i5', 'i3', 'i1'])
    expect(parts[2]).toMatchObject({
      ...{ from: { name: 'Sender 1', email: 's1@example.com' }, date: time(1), text: '' },
      ...{ to: [{ name: 'Me', email: 'me@example.com' }], cc: [] },
    })
  })
  it('leaves out files that are only pictures in the text', () => {
    const files = [
      { name: 'Logo.png', type: 'image/png', size: 10 },
      { name: 'plan.pdf', type: 'application/pdf', size: 20 },
    ]
    const html = '<img src="data:," originalsrc="cid:logo.png@01DB">'
    expect(partsOf(item(1, { files, html }))[0]?.files).toEqual([files[1]])
    expect(partsOf(item(1, { files }))[0]?.files).toEqual(files)
    expect(partsOf(item(1, { files, attached: false }))[0]?.files).toEqual([])
    const odd = [null, { name: 5 }, { name: 'a', type: {}, size: -1 }]
    expect(partsOf(item(1, { files: odd }))[0]?.files).toEqual([{ name: 'a', type: '', size: 0 }])
  })
  it('takes nothing that makes no sense', () => {
    for (const raw of [null, [], {}, { at: 'x', items: [item(1)] }, { at: NOW, items: [] }])
      expect(parseTalk(raw)).toBeNull()
    expect(talk(item(1), 'x')).toBeNull()
    expect(talk(item(1, { id: '' }))).toBeNull()
    expect(
      partsOf(item(1, { from: { name: 'A', email: 'a b@x' }, date: 'soon' }))[0],
    ).toMatchObject({
      ...{ from: { name: 'A', email: '' }, date: 0 },
    })
  })
  it('is whole with the text of the newest mail and nothing newer in the list', () => {
    const known = talk(item(5), item(1))!
    expect(isWhole(known, time(1))).toBe(true)
    expect(isWhole(known, 0)).toBe(true)
    expect(isWhole(known, time(0))).toBe(false)
    expect(isWhole(talk(item(5), item(1, { html: '' }))!, time(1))).toBe(false)
    // An answer that is not sent yet can be empty.
    expect(isWhole(talk(item(5), item(1, { html: '', draft: true }))!, time(1))).toBe(true)
  })
  it('loses the text of the oldest mails first when it is too long', () => {
    const html = 'é'.repeat(50)
    const parts = partsOf(item(1, { html }), item(2, { html }), item(3, { html }))
    expect(wholeOf('', parts, 300).parts.every((part) => part.html)).toBe(true)
    const { subject, parts: short } = wholeOf('', parts, 220)
    expect(subject).toBe('Subject 3')
    expect(short.map((part) => [part.html, part.text])).toEqual([
      ['', 'Words 3'],
      [html, ''],
      [html, ''],
    ])
  })
  it('knows when the newest mail came', () => {
    const known = loaded(packet(0, 5, 5))
    expect([known.dateOf('k3'), known.dateOf('k9')]).toEqual([time(3), 0])
  })
})
