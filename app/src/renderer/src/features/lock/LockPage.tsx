import type { ReactNode } from 'react'
import { Arcade } from '@/components/Arcade'
import { AppLogo } from '@/components/AppLogo'

/** The page that asks for a passcode or sets one. It looks like signing in in the browser (gate.css). */
export function LockPage({
  label,
  setting,
  children,
}: {
  label: string
  /** Part of the app, not the lock itself. */
  setting?: boolean
  children: ReactNode
}) {
  return (
    <div
      className="lock"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-setting={setting || undefined}
    >
      <div className="titlebar" />
      <div className="web-gate">
        <div className="web-pane scroll">
          <div className="web-brand">
            <AppLogo size={32} />
            Atrium
          </div>
          {children}
        </div>
        <Arcade />
      </div>
    </div>
  )
}
