import { Fragment } from 'react'
import type { Part } from '@/lib/oneLine'

/** A message in one line, with what is bold in bold. */
export function OneLine({ parts }: { parts: Part[] }) {
  return parts.map((part, i) =>
    part.bold ? <b key={i}>{part.text}</b> : <Fragment key={i}>{part.text}</Fragment>,
  )
}
