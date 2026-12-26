import type { CSSProperties, ReactNode } from 'react'

/** Two leaves in an arch. They open when the visitor gets there, on the light of a network. */
export function Door({
  name,
  glow,
  children,
}: {
  name: string
  glow: string
  /** What stands in the light. */
  children: ReactNode
}) {
  return (
    <li data-reveal style={{ '--glow': glow } as CSSProperties}>
      <span className="land-door">
        <span className="land-room">
          <span className="land-guest">{children}</span>
        </span>
        <i className="land-leaf" />
        <i className="land-leaf right" />
      </span>
      <span className="land-name">{name}</span>
    </li>
  )
}
