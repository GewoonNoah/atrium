import type { CSSProperties, ReactNode } from 'react'
import type { Mailbox } from '@/api/mail'
import type { MailWebState } from '@shared/ipc'
import { boxColor, boxLetters } from '@/lib/mail'

/** A logo, with another picture for dark themes when it has one. */
export function LogoPicture({ logo, dark, size }: { logo: string; dark?: string; size: number }) {
  const picture = (src: string, theme?: string): ReactNode => (
    <img
      className={theme ? `box-mark ${theme}` : 'box-mark'}
      src={src}
      alt=""
      width={size}
      height={size}
      // The row around it is what people drag.
      draggable={false}
    />
  )
  if (!dark) return picture(logo)
  // The styles show the one of the theme, so that a change of theme needs no drawing again.
  return (
    <>
      {picture(logo, 'in-light')}
      {picture(dark, 'in-dark')}
    </>
  )
}

/** The logo of a mailbox, or its letters on a tint of its colour, readable in light and dark. */
export function BoxMark({ box, size = 24 }: { box: Mailbox; size?: number }) {
  if (box.logo) return <LogoPicture logo={box.logo} dark={box.logo_dark} size={size} />
  return (
    <span
      className="box-mark"
      style={
        {
          '--account': boxColor(box),
          width: size,
          height: size,
          fontSize: Math.round(size * 0.42),
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {boxLetters(box)}
    </span>
  )
}

/**
 * The name of a mailbox beside a mail, where mail of several mailboxes is together, with its logo
 * when it has one. Its letters would be too small to read here; the colour is there already.
 */
export function BoxTag({ box }: { box: Mailbox }) {
  return (
    <span
      className="account-tag"
      style={{ '--account': boxColor(box) } as CSSProperties}
      title={box.email}
    >
      {box.logo && <LogoPicture logo={box.logo} dark={box.logo_dark} size={12} />}
      <bdi className="truncate">{box.name}</bdi>
    </span>
  )
}

/** What is wrong with a mailbox, or null when all is well. */
export function boxProblem(box: Mailbox, web?: MailWebState): string | null {
  if (box.state === 'needs_password')
    return box.provider === 'microsoft' ? 'Sign in again' : 'Needs a new password'
  if (box.state === 'offline') return 'Offline'
  if (web?.status === 'signed_out') return 'Sign in again'
  if (web?.status === 'failed') return 'The page did not open'
  return null
}

export function boxStatus(box: Mailbox, web?: MailWebState): string {
  const problem = boxProblem(box, web)
  if (problem) return problem
  if (box.kind === 'web') {
    if (web?.status === 'loading') return 'Loading…'
    if (web?.status === 'ready') return 'Signed in'
    return 'In its own page'
  }
  return box.state === 'connecting' ? 'Connecting…' : 'Connected'
}
