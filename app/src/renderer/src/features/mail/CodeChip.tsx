import { Copy } from 'lucide-react'
import { Tick } from '@/components/Tick'
import { useStore } from '@/store'

export function copyCode(code: string): void {
  const { showToast } = useStore.getState()
  navigator.clipboard.writeText(code).then(
    () => showToast('Code copied', { tone: 'done' }),
    () => showToast('Could not copy', { tone: 'error' }),
  )
}

/** The sign-in code of a new mail, to copy without opening it. */
export function CodeChip({ id }: { id: string }) {
  const code = useStore((s) => s.mail.codes[id])
  if (!code) return null
  return (
    <button
      type="button"
      className="mail-code-chip"
      aria-label={`Copy the code ${code}`}
      title="Copy the code"
      onClick={() => copyCode(code)}
    >
      {code} <Copy size={12} aria-hidden="true" />
      <Tick />
    </button>
  )
}
