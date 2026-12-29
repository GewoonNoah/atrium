import { ImagePlus } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import type { MailPicture } from '@/api/mail'
import { readPicture } from '@/lib/signaturePicture'

/** To choose a picture as the logo of a mailbox or a calendar account, or to take it away. */
export function LogoField(props: {
  /** How it looks now. */
  mark: ReactNode
  /** There is a logo to take away. */
  has: boolean
  busy: boolean
  run: (action: () => Promise<void>) => Promise<void>
  onChange: (picture: MailPicture | null) => void
}) {
  const { mark, has, busy, run, onChange } = props
  const picker = useRef<HTMLInputElement>(null)
  const choose = (file?: File): void =>
    void run(async () => {
      if (file) onChange(await readPicture(file))
    })
  return (
    <div className="mail-form-field">
      <span className="dlg-label">Logo</span>
      <div className="mail-logo">
        {mark}
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <ImagePlus size={15} aria-hidden="true" />
          {has ? 'Another picture…' : 'Choose a logo…'}
        </button>
        {has && (
          <button type="button" className="btn" disabled={busy} onClick={() => onChange(null)}>
            Remove logo
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            choose(e.target.files?.[0])
            e.target.value = ''
          }}
        />
      </div>
      <span className="dlg-meta">Only you see it. A square picture works best.</span>
    </div>
  )
}
