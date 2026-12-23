/** One field that looks like a box per digit, so pasting and autofill work as usual. */
export function CodeInput({
  length,
  value,
  disabled,
  onChange,
  onComplete,
}: {
  length: number
  value: string
  disabled: boolean
  onChange: (value: string) => void
  onComplete: (value: string) => void
}) {
  return (
    <div className="auth-code">
      <input
        aria-label={`Code of ${length} digits`}
        inputMode="numeric"
        autoComplete="one-time-code"
        value={value}
        readOnly={disabled}
        autoFocus
        data-autofocus
        onChange={(e) => {
          const next = e.target.value.replace(/\D/g, '').slice(0, length)
          if (next === value) return
          onChange(next)
          if (next.length === length) onComplete(next)
        }}
        // The boxes show no caret of their own, so typing always goes on at the end.
        onSelect={(e) => {
          const end = e.currentTarget.value.length
          if (e.currentTarget.selectionStart !== end) e.currentTarget.setSelectionRange(end, end)
        }}
      />
      {Array.from({ length }, (_, i) => (
        <span
          key={i}
          aria-hidden="true"
          className={i === value.length ? 'next' : i < value.length ? 'full' : undefined}
        >
          {value[i]}
        </span>
      ))}
    </div>
  )
}
