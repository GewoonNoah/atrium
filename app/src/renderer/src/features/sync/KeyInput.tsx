import { Check } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { groupKey, KEY_GROUPS } from './forms'

const EMPTY = Array.from({ length: KEY_GROUPS }, () => '••••').join(' ')

/** The recovery key in the groups it was shown in. What is still missing stays visible as dots. */
export function KeyInput({
  value,
  disabled,
  onChange,
  onEnter,
}: {
  value: string
  disabled: boolean
  onChange: (value: string) => void
  onEnter: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<number | null>(null)
  // Grouping moves the text, and React would then leave the caret at the end.
  useLayoutEffect(() => {
    if (caret.current === null) return
    field.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  })
  const groups = Math.floor((value.length + 1) / 5)
  return (
    <div className="auth-key">
      <div className="auth-key-box">
        <div aria-hidden="true">
          <span>{value}</span>
          {EMPTY.slice(value.length)}
        </div>
        <textarea
          ref={field}
          aria-label="Recovery key"
          rows={1}
          value={value}
          readOnly={disabled}
          onChange={(e) => {
            const next = groupKey(e.target.value, e.target.selectionStart)
            caret.current = next.caret
            // Same text again (only a space was removed): React would not render, so do it here.
            if (next.text === value) {
              e.target.value = next.text
              e.target.setSelectionRange(next.caret, next.caret)
            }
            onChange(next.text)
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return
            e.preventDefault()
            onEnter()
          }}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="characters"
          autoFocus
        />
      </div>
      <p>
        <span>Paste it or type it. Dashes do not matter.</span>
        <span className={groups === KEY_GROUPS ? 'done' : undefined}>
          {groups === KEY_GROUPS && <Check size={13} aria-hidden="true" />}
          {groups} / {KEY_GROUPS}
        </span>
      </p>
    </div>
  )
}
