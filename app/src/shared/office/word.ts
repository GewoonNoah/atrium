import { all, child, escapeHtml, find, parseXml, textOf, type Node } from './xml'
import { base64, utf8, type Zip } from './zip'

/** A .docx as plain HTML: text, headings, lists, tables, links and pictures. */

const PICTURES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
}
const MAX_PICTURES = 40 * 1024 * 1024

const on = (props: Node | undefined, name: string): boolean => {
  const node = child(props, name)
  return !!node && !/^(0|false|none|off)$/.test(node.attrs['w:val'] ?? '')
}

function roman(n: number): string {
  const steps: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
    [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ] // prettier-ignore
  let out = ''
  for (const [value, text] of steps) for (; n >= value; n -= value) out += text
  return out
}

const letters = (n: number): string =>
  String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.ceil(n / 26))

function count(n: number, format: string): string {
  if (format === 'lowerLetter') return letters(n)
  if (format === 'upperLetter') return letters(n).toUpperCase()
  if (format === 'lowerRoman') return roman(Math.min(n, 4000))
  if (format === 'upperRoman') return roman(Math.min(n, 4000)).toUpperCase()
  return String(n)
}

interface Level {
  format: string
  text: string
  start: number
}

export function relations(zip: Zip, name: string): Map<string, string> {
  const file = zip(name)
  const out = new Map<string, string>()
  if (!file) return out
  for (const r of all(child(parseXml(utf8(file)), 'Relationships'), 'Relationship'))
    out.set(r.attrs.Id ?? '', r.attrs.Target ?? '')
  return out
}

export function wordToHtml(zip: Zip): string {
  const main = zip('word/document.xml')
  if (!main) throw new Error('no document')
  const body = find(parseXml(utf8(main)), 'w:body')
  const links = relations(zip, 'word/_rels/document.xml.rels')

  const headings = new Map<string, number>()
  /** A style such as "List Number" brings the list with it. */
  const styleLists = new Map<string, Node>()
  const styles = zip('word/styles.xml')
  if (styles) {
    for (const s of all(child(parseXml(utf8(styles)), 'w:styles'), 'w:style')) {
      const name = child(s, 'w:name')?.attrs['w:val']?.toLowerCase() ?? ''
      const level = name === 'title' ? 1 : Number(/^heading (\d)$/.exec(name)?.[1] ?? 0)
      const list = child(child(s, 'w:pPr'), 'w:numPr')
      if (list) styleLists.set(s.attrs['w:styleId'] ?? '', list)
      if (level) headings.set(s.attrs['w:styleId'] ?? '', Math.min(level, 6))
    }
  }

  const lists = new Map<string, Level[]>()
  const numbering = zip('word/numbering.xml')
  if (numbering) {
    const root = child(parseXml(utf8(numbering)), 'w:numbering')
    const kinds = new Map(
      all(root, 'w:abstractNum').map((a) => [
        a.attrs['w:abstractNumId'],
        all(a, 'w:lvl').map((l) => ({
          format: child(l, 'w:numFmt')?.attrs['w:val'] ?? 'decimal',
          text: child(l, 'w:lvlText')?.attrs['w:val'] ?? '%1.',
          start: Number(child(l, 'w:start')?.attrs['w:val'] ?? 1),
        })),
      ]),
    )
    for (const n of all(root, 'w:num')) {
      const kind = kinds.get(child(n, 'w:abstractNumId')?.attrs['w:val'] ?? '')
      if (kind) lists.set(n.attrs['w:numId'] ?? '', kind)
    }
  }
  const counters = new Map<string, number[]>()
  const marker = (id: string, depth: number): string => {
    const levels = lists.get(id)
    const level = levels?.[depth]
    if (!levels || !level || level.format === 'bullet') return '•'
    if (level.format === 'none') return ''
    const counts = counters.get(id) ?? []
    counters.set(id, counts)
    counts.length = Math.min(counts.length, depth + 1)
    for (let i = 0; i <= depth; i += 1)
      counts[i] ??= (levels[i]?.start ?? 1) - (i === depth ? 1 : 0)
    counts[depth]! += 1
    return level.text.replace(/%(\d)/g, (_, n: string) =>
      count(counts[Number(n) - 1] ?? 1, levels[Number(n) - 1]?.format ?? 'decimal'),
    )
  }

  let pictureBytes = 0
  const picture = (node: Node): string => {
    const id = find(node, 'a:blip')?.attrs['r:embed'] ?? find(node, 'v:imagedata')?.attrs['r:id']
    const target = id && links.get(id)
    if (!target) return ''
    const name = target.startsWith('/') ? target.slice(1) : `word/${target}`
    const mime = PICTURES[name.split('.').pop()?.toLowerCase() ?? '']
    const file = mime ? zip(name, MAX_PICTURES) : null
    if (!file || (pictureBytes += file.length) > MAX_PICTURES) return '<i class="gone">▨</i>'
    const wide = Number(find(node, 'wp:extent')?.attrs.cx ?? 0) / 9525
    const size = wide > 0 ? ` width="${Math.round(Math.min(wide, 900))}"` : ''
    return `<img alt=""${size} src="data:${mime};base64,${base64(file)}">`
  }

  const run = (node: Node): string => {
    const props = child(node, 'w:rPr')
    let html = ''
    for (const c of node.children) {
      if (c.name === 'w:t') html += escapeHtml(textOf(c))
      else if (c.name === 'w:tab') html += '&#9;'
      else if (c.name === 'w:br' || c.name === 'w:cr')
        html += c.attrs['w:type'] === 'page' ? '<hr>' : '<br>'
      else if (c.name === 'w:noBreakHyphen') html += '-'
      else if (c.name === 'w:drawing' || c.name === 'w:pict') html += picture(c)
      else if (c.name === 'mc:AlternateContent') {
        const choice = child(c, 'mc:Choice')
        if (choice) html += picture(choice)
      }
    }
    if (!html || on(props, 'w:vanish')) return ''
    if (on(props, 'w:b')) html = `<b>${html}</b>`
    if (on(props, 'w:i')) html = `<i>${html}</i>`
    if (on(props, 'w:u')) html = `<u>${html}</u>`
    if (on(props, 'w:strike')) html = `<s>${html}</s>`
    if (on(props, 'w:highlight')) html = `<mark>${html}</mark>`
    const raised = child(props, 'w:vertAlign')?.attrs['w:val']
    if (raised === 'superscript') html = `<sup>${html}</sup>`
    if (raised === 'subscript') html = `<sub>${html}</sub>`
    const colour = child(props, 'w:color')?.attrs['w:val'] ?? ''
    // Black is left to the page, so a dark window stays readable.
    if (/^[\da-f]{6}$/i.test(colour) && !/^0+$/.test(colour))
      html = `<span style="color:#${colour}">${html}</span>`
    return html
  }

  const inline = (node: Node): string =>
    node.children
      .map((c) => {
        if (c.name === 'w:r') return run(c)
        if (c.name === 'w:hyperlink') {
          const target = links.get(c.attrs['r:id'] ?? '') ?? ''
          const text = inline(c)
          return /^(https?|mailto):/i.test(target)
            ? `<a href="${escapeHtml(target)}" title="${escapeHtml(target)}">${text}</a>`
            : text
        }
        // Text that was taken out while tracking changes (w:del) stays out.
        return ['w:ins', 'w:smartTag', 'w:sdt', 'w:sdtContent', 'w:fldSimple'].includes(c.name)
          ? inline(c)
          : ''
      })
      .join('')

  const paragraph = (node: Node): string => {
    const props = child(node, 'w:pPr')
    const html = inline(node)
    const style = child(props, 'w:pStyle')?.attrs['w:val'] ?? ''
    const level = headings.get(style)
    const align = child(props, 'w:jc')?.attrs['w:val'] ?? ''
    const place = /^(center|right|end)$/.test(align)
      ? ` style="text-align:${align === 'end' ? 'right' : align}"`
      : ''
    const list = child(props, 'w:numPr') ?? styleLists.get(style)
    const id = child(list, 'w:numId')?.attrs['w:val'] ?? '0'
    if (id !== '0' && list) {
      const depth = Math.min(8, Number(child(list, 'w:ilvl')?.attrs['w:val'] ?? 0) || 0)
      const mark = escapeHtml(marker(id, depth))
      const tag = level ? `h${level}` : 'div'
      return `<${tag} class="li" style="margin-left:${depth * 24}px"><span>${mark}</span><span>${html}</span></${tag}>`
    }
    return level ? `<h${level}${place}>${html}</h${level}>` : `<p${place}>${html || '&#160;'}</p>`
  }

  const table = (node: Node): string =>
    `<table>${all(node, 'w:tr')
      .map(
        (row) =>
          `<tr>${all(row, 'w:tc')
            .map((cell) => {
              const span = Number(child(child(cell, 'w:tcPr'), 'w:gridSpan')?.attrs['w:val'] ?? 1)
              return `<td${span > 1 ? ` colspan="${Math.min(span, 100)}"` : ''}>${blocks(cell)}</td>`
            })
            .join('')}</tr>`,
      )
      .join('')}</table>`

  const blocks = (node: Node): string =>
    node.children
      .map((c) => {
        if (c.name === 'w:p') return paragraph(c)
        if (c.name === 'w:tbl') return table(c)
        return c.name === 'w:sdt' || c.name === 'w:sdtContent' || c.name === 'w:ins'
          ? blocks(c)
          : ''
      })
      .join('')

  return `<article>${body ? blocks(body) : ''}</article>`
}
