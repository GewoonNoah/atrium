import { ChevronsUpDown } from 'lucide-react'
import type { ReactNode } from 'react'

/** A choice at the end of a row, without a box around it. */
export function Pick({
  label,
  value,
  onChange,
  disabled,
  children,
}: {
  /** For a row that is not a label of it. */
  label?: string
  value: string
  onChange: (value: string) => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <span className="cal-choice">
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {children}
      </select>
      {!disabled && <ChevronsUpDown size={14} aria-hidden="true" />}
    </span>
  )
}
