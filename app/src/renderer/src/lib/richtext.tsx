import { createElement, Fragment, type ReactNode } from 'react'
import { Spoiler } from '@/components/Spoiler'
import { misleadingHost } from './linkHost'
import { linkify } from './links'

const TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'del', 'code', 'pre', 'blockquote'])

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

function convert(node: Node, key: number, words: Words): ReactNode {
  // A code block already ends its own line: the line break right after it would leave a gap.
  const afterBlock = node.previousSibling?.nodeName === 'PRE'
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? ''
    return <Fragment key={key}>{words(afterBlock ? text.replace(/^\n/, '') : text)}</Fragment>
  }
  if (!(node instanceof Element)) return null
  const tag = node.tagName.toLowerCase()
  if (tag === 'br') return afterBlock ? null : <br key={key} />
  if (tag === 'script' || tag === 'style') return null
  const inside = tag === 'a' || tag === 'code' || tag === 'pre' ? asIs : words
  const children = [...node.childNodes].map((child, i) => convert(child, i, inside))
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
  if (TAGS.has(tag)) return createElement(tag, { key }, ...children)
  return <Fragment key={key}>{children}</Fragment>
}

/** Rebuilds the core's formatted text as React elements. Unknown markup becomes plain text. */
export function richText(html: string, words: Words = asIs): ReactNode {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  return [...doc.body.childNodes].map((node, i) => convert(node, i, words))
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
