import { createElement, Fragment, type ReactNode } from 'react'
import { Spoiler } from '@/components/Spoiler'
import { misleadingHost } from './linkHost'
import { linkify } from './links'
import { pipeTables, type Piece, type PipeTable } from './pipeTable'
import { strayMarks } from './strayMarks'

const TAGS = new Set(
  'b strong i em u s del code pre blockquote ul ol li sub sup thead tbody tr th td'.split(' '),
)
/** These start and end a line themselves. */
const BLOCKS = new Set(
  'PRE P UL OL LI TABLE THEAD TBODY TR TH TD BLOCKQUOTE H1 H2 H3 H4 H5 H6'.split(' '),
)
/** In these only their own parts count, not the spaces and line breaks between them. */
const HOLDERS = new Set('UL OL TABLE THEAD TBODY TR'.split(' '))

function safeHref(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
  } catch {
    return null
  }
}

/** Draws a piece of plain text, for example with its phone numbers as links. */
export type Words = (text: string) => ReactNode
const asIs: Words = (text) => text

const isBlock = (node: Node | null): boolean => !!node && BLOCKS.has(node.nodeName)

/** The text of a node as it shows: a message keeps its line breaks, but not those of the HTML itself. */
function shownText(node: Node): string {
  const text = node.textContent ?? ''
  if (text.trim() === '') {
    if (HOLDERS.has(node.parentNode?.nodeName ?? '')) return ''
    if (text.includes('\n') && (isBlock(node.previousSibling) || isBlock(node.nextSibling)))
      return ''
  }
  const before = node.previousSibling
  // A block and a <br> already end the line: the line break after it would leave a gap.
  return before?.nodeName === 'BR' || isBlock(before) ? text.replace(/^\n/, '') : text
}

/** A small line under a card, such as where it is from and when. Slack sends it as raised text. */
const isFoot = (node: Element): boolean =>
  node.parentNode?.nodeName === 'BLOCKQUOTE' ||
  (node.parentNode?.nodeName !== 'BODY' &&
    node.parentNode?.textContent?.trim() === node.textContent?.trim())

function drawPieces(pieces: Piece<Node>[], words: Words): ReactNode {
  return pieces.map((piece, i) => {
    if ('text' in piece) return <Fragment key={i}>{words(piece.text)}</Fragment>
    if ('end' in piece) return <br key={i} />
    return convert(piece.node, i, words)
  })
}

function drawTable({ head, rows }: PipeTable<Node>, key: number, words: Words): ReactNode {
  return (
    <div key={key} className="msg-table">
      <table>
        <thead>
          <tr>
            {head.map((cell, i) => (
              <th key={i}>{drawPieces(cell, words)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={at}>
              {row.map((cell, i) => (
                <td key={i}>{drawPieces(cell, words)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function inside(parent: Node, words: Words): ReactNode[] {
  const pieces: Piece<Node>[] = []
  for (const node of parent.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = shownText(node)
      if (text) pieces.push({ text })
    } else if (node.nodeName === 'BR') {
      const before = node.previousSibling
      if (!isBlock(before) || before?.nodeName === 'BLOCKQUOTE') pieces.push({ end: true })
    } else pieces.push({ node })
  }
  const code = parent.nodeName === 'CODE' || parent.nodeName === 'PRE'
  return (code ? pieces : pipeTables(pieces)).map((piece, i) =>
    'table' in piece ? (
      drawTable(piece.table, i, words)
    ) : (
      <Fragment key={i}>{drawPieces([piece], words)}</Fragment>
    ),
  )
}

/** A number of a list, which HTML has as text. */
const whole = (node: Element, name: string): number | undefined => {
  const value = Number.parseInt(node.getAttribute(name) ?? '', 10)
  return Number.isNaN(value) ? undefined : value
}

function convert(node: Node, key: number, words: Words): ReactNode {
  if (!(node instanceof Element)) return null
  const tag = node.tagName.toLowerCase()
  if (tag === 'script' || tag === 'style') return null
  const children = inside(node, tag === 'a' || tag === 'code' || tag === 'pre' ? asIs : words)
  if (tag === 'a') {
    const href = safeHref(node.getAttribute('href'))
    if (href) {
      const real = misleadingHost(node.textContent ?? '', href)
      return (
        <Fragment key={key}>
          <a href={href} title={href} target="_blank" rel="noreferrer">
            {children}
          </a>
          {real && <span className="link-host">({real})</span>}
        </Fragment>
      )
    }
  }
  if (tag === 'span' && node.hasAttribute('data-mx-spoiler'))
    return <Spoiler key={key}>{children}</Spoiler>
  if (tag === 'table')
    return (
      // Without names for its columns it only puts things next to each other.
      <div key={key} className={node.querySelector('th') ? 'msg-table' : 'msg-table fields'}>
        <table>{children}</table>
      </div>
    )
  if (tag === 'sup' && isFoot(node))
    return (
      <small key={key} className="msg-foot">
        {children}
      </small>
    )
  // Not a <p>: that cannot have a table in it.
  if (tag === 'p' || /^h[1-6]$/.test(tag))
    return (
      <div key={key} className="msg-par">
        {tag === 'p' ? children : <strong>{children}</strong>}
      </div>
    )
  if (tag === 'ol') return createElement(tag, { key, start: whole(node, 'start') }, ...children)
  if (tag === 'li') return createElement(tag, { key, value: whole(node, 'value') }, ...children)
  if (TAGS.has(tag)) return createElement(tag, { key }, ...children)
  return <Fragment key={key}>{children}</Fragment>
}

/** Rebuilds the core's formatted text as React elements. Unknown markup becomes plain text. */
export function richText(html: string, words: Words = asIs): ReactNode {
  const doc = new DOMParser().parseFromString(strayMarks(html), 'text/html')
  // An address that the network did not make a link of is one here too, but not in a link or code.
  return inside(doc.body, (text) => plainText(text, words))
}

export function plainText(text: string, words: Words = asIs): ReactNode {
  return linkify(text).map((segment, i) =>
    segment.type === 'text' ? (
      <Fragment key={i}>{words(segment.value)}</Fragment>
    ) : (
      <a key={i} href={segment.href} title={segment.href} target="_blank" rel="noreferrer">
        {segment.value}
      </a>
    ),
  )
}
