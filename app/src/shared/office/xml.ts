/** Just enough XML for Office files: elements, attributes and text. No entities of its own. */

export interface Node {
  /** With its prefix, such as "w:p". Empty for text. */
  name: string
  attrs: Record<string, string>
  children: Node[]
  text: string
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, code: string) => {
    if (code[0] !== '#') return NAMED[code] ?? all
    const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
  })
}

const MAX_DEPTH = 200

export function parseXml(source: string): Node {
  const root: Node = { name: '', attrs: {}, children: [], text: '' }
  const stack = [root]
  let at = 0
  while (at < source.length) {
    const open = source.indexOf('<', at)
    const top = stack.at(-1)!
    const text = source.slice(at, open < 0 ? source.length : open)
    if (text) top.children.push({ name: '', attrs: {}, children: [], text: decode(text) })
    if (open < 0) break
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open)
      at = end < 0 ? source.length : end + 3
      continue
    }
    const close = source.indexOf('>', open)
    if (close < 0) break
    at = close + 1
    const tag = source.slice(open + 1, close)
    if (tag[0] === '?' || tag[0] === '!') continue
    if (tag[0] === '/') {
      if (stack.length > 1) stack.pop()
      continue
    }
    const name = /^[^\s/]+/.exec(tag)?.[0] ?? ''
    const attrs: Record<string, string> = {}
    for (const m of tag.slice(name.length).matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
      attrs[m[1]!] = decode(m[2] ?? m[3] ?? '')
    const node: Node = { name, attrs, children: [], text: '' }
    top.children.push(node)
    if (!tag.endsWith('/')) {
      if (stack.length > MAX_DEPTH) throw new Error('nested too deep')
      stack.push(node)
    }
  }
  return root
}

export const child = (node: Node | undefined, name: string): Node | undefined =>
  node?.children.find((c) => c.name === name)

export const all = (node: Node | undefined, name: string): Node[] =>
  node?.children.filter((c) => c.name === name) ?? []

/** The first one at any depth. */
export function find(node: Node, name: string): Node | undefined {
  for (const c of node.children) {
    if (c.name === name) return c
    const deeper = find(c, name)
    if (deeper) return deeper
  }
  return undefined
}

export const textOf = (node: Node | undefined): string =>
  node ? node.text + node.children.map(textOf).join('') : ''

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
