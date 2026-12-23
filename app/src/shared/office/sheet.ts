import { relations } from './word'
import { all, child, escapeHtml, parseXml, textOf } from './xml'
import { utf8, type Zip } from './zip'

/** Excel and csv as tables: what the cells show, without formulas or colours. */

const MAX_ROWS = 5000
const MAX_COLUMNS = 200
const DAY = 86_400_000

type Format = 'date' | 'time' | 'moment' | 'percent' | null

function formatOf(id: number, code: string): Format {
  if (id === 9 || id === 10) return 'percent'
  if (id >= 14 && id <= 17) return 'date'
  if (id === 22) return 'moment'
  if ((id >= 18 && id <= 21) || (id >= 45 && id <= 47)) return 'time'
  const plain = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '').toLowerCase()
  if (plain.includes('%')) return 'percent'
  const day = /[dy]/.test(plain)
  const clock = /[hs]/.test(plain)
  return day && clock ? 'moment' : day ? 'date' : clock ? 'time' : null
}

function show(value: string, format: Format, locale: string): string {
  const n = Number(value)
  if (value === '' || !Number.isFinite(n)) return value
  if (format === 'percent')
    return n.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 })
  if (format) {
    // Day 25569 is 1 January 1970. A cell has no time zone.
    const at = new Date(Math.round((n - 25569) * DAY))
    if (Number.isNaN(at.getTime())) return value
    return at.toLocaleString(locale, {
      timeZone: 'UTC',
      ...(format === 'time' ? {} : { dateStyle: 'medium' }),
      ...(format === 'date' ? {} : { timeStyle: 'short' }),
    })
  }
  // Whole numbers stay as they are: they may be a year, a code or an account number.
  return Number.isInteger(n) ? value : n.toLocaleString(locale, { maximumFractionDigits: 6 })
}

export function columnOf(ref: string): number {
  let n = 0
  for (const c of /^[A-Z]{1,3}/.exec(ref)?.[0] ?? '') n = n * 26 + c.charCodeAt(0) - 64
  return n - 1
}

export function tableHtml(rows: string[][], more: boolean): string {
  const width = Math.min(
    MAX_COLUMNS,
    rows.reduce((n, r) => Math.max(n, r.length), 0),
  )
  const name = (i: number): string =>
    (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') +
    String.fromCharCode(65 + (i % 26))
  const head = Array.from({ length: width }, (_, i) => `<th>${name(i)}</th>`).join('')
  const body = rows
    .map((row, y) => {
      const cells = Array.from({ length: width }, (_, x) => {
        const text = row[x] ?? ''
        const number = /^-?[\d.,\s]+%?$/.test(text) && /\d/.test(text)
        return `<td${number ? ' class="n"' : ''}>${escapeHtml(text)}</td>`
      }).join('')
      return `<tr><th>${y + 1}</th>${cells}</tr>`
    })
    .join('')
  const rest = more ? '<p class="more">…</p>' : ''
  return `<div class="grid"><table><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>${rest}`
}

export function sheetToHtml(zip: Zip, locale: string): string {
  const book = zip('xl/workbook.xml')
  if (!book) throw new Error('no workbook')
  const read = (name: string): ReturnType<typeof parseXml> | undefined => {
    const file = zip(name, 60 * 1024 * 1024)
    return file ? parseXml(utf8(file)) : undefined
  }
  const targets = relations(zip, 'xl/_rels/workbook.xml.rels')
  const shared = all(child(read('xl/sharedStrings.xml'), 'sst'), 'si').map((si) =>
    // Rich text is in runs; the reading aid above Japanese (rPh) is not part of it.
    [child(si, 't'), ...all(si, 'r').map((r) => child(r, 't'))].map(textOf).join(''),
  )
  const styles = child(read('xl/styles.xml'), 'styleSheet')
  const codes = new Map(
    all(child(styles, 'numFmts'), 'numFmt').map((f) => [
      f.attrs.numFmtId,
      f.attrs.formatCode ?? '',
    ]),
  )
  const formats = all(child(styles, 'cellXfs'), 'xf').map((xf) =>
    formatOf(Number(xf.attrs.numFmtId ?? 0), codes.get(xf.attrs.numFmtId) ?? ''),
  )

  const sheets = all(child(child(parseXml(utf8(book)), 'workbook'), 'sheets'), 'sheet')
    .filter((s) => !s.attrs.state || s.attrs.state === 'visible')
    .slice(0, 30)
  const parts = sheets.map((sheet, i) => {
    const target = targets.get(sheet.attrs['r:id'] ?? '') ?? ''
    const file = target.startsWith('/') ? target.slice(1) : `xl/${target}`
    const data = child(child(read(file), 'worksheet'), 'sheetData')
    const rows: string[][] = []
    let more = false
    for (const row of all(data, 'row')) {
      const y = Number(row.attrs.r ?? rows.length + 1) - 1
      if (y >= MAX_ROWS) {
        more = true
        break
      }
      while (rows.length <= y) rows.push([])
      let next = 0
      for (const c of all(row, 'c')) {
        const x = c.attrs.r ? columnOf(c.attrs.r) : next
        next = x + 1
        if (x < 0 || x >= MAX_COLUMNS) continue
        const value = textOf(child(c, 'v'))
        const line = rows[y]!
        while (line.length < x) line.push('')
        if (c.attrs.t === 's') line[x] = shared[Number(value)] ?? ''
        else if (c.attrs.t === 'inlineStr') line[x] = textOf(child(c, 'is'))
        else if (c.attrs.t === 'b') line[x] = value === '1' ? '✓' : '✗'
        else if (c.attrs.t === 'str' || c.attrs.t === 'e') line[x] = value
        else line[x] = show(value, formats[Number(c.attrs.s ?? 0)] ?? null, locale)
      }
    }
    return { id: `s${i}`, name: escapeHtml(sheet.attrs.name ?? ''), html: tableHtml(rows, more) }
  })
  const tabs = parts.map((p) => `<a href="#${p.id}">${p.name}</a>`).join('')
  return (
    (parts.length > 1 ? `<nav>${tabs}</nav>` : '') +
    parts.map((p) => `<section id="${p.id}"><h2>${p.name}</h2>${p.html}</section>`).join('')
  )
}

/** Reads csv with whatever separator its first line uses. */
export function parseCsv(text: string): { rows: string[][]; more: boolean } {
  const first = text.slice(0, text.search(/\r?\n|$/))
  const mark = [';', '\t', ',', '|'].reduce((best, c) =>
    first.split(c).length > first.split(best).length ? c : best,
  )
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]!
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') [cell, i] = [`${cell}"`, i + 1]
      else quoted = false
    } else if (c === '"' && cell === '') quoted = true
    else if (c === mark) [cell] = ['', row.push(cell)]
    else if (c === '\n') {
      row.push(cell.replace(/\r$/, ''))
      rows.push(row)
      if (rows.length >= MAX_ROWS) return { rows, more: i < text.length - 1 }
      ;[row, cell] = [[], '']
    } else cell += c
  }
  if (cell || row.length > 0) rows.push([...row, cell])
  return { rows, more: false }
}
