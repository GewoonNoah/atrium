import type { ReactNode } from 'react'
import { td } from '@/lib/i18n'
import { useVoiceText } from '@/lib/voiceText'
import { Problem, Row } from './kit'

/** Gets or removes the speech model of this computer. The same model serves all of Atrium. */
export function SpeechModelRow({
  id,
  title,
  hint,
  children,
}: {
  id?: string
  title: string
  hint: string
  /** Another way, shown while the model is not here. */
  children?: ReactNode
}) {
  const model = useVoiceText((s) => s.model)
  const busy = model.status === 'downloading'
  return (
    <>
      <Row id={id} title={title} hint={hint}>
        {busy && (
          <span className="secret-state" aria-live="off">{`Downloading: ${model.percent}%`}</span>
        )}
        {model.status === 'none' ? (
          <>
            {children}
            <button
              type="button"
              className="btn primary"
              onClick={() => void window.atrium?.downloadSpeech()}
            >
              Download
            </button>
          </>
        ) : (
          <button type="button" className="btn" onClick={() => void window.atrium?.removeSpeech()}>
            {busy ? 'Cancel' : 'Remove'}
          </button>
        )}
      </Row>
      {model.status === 'none' && model.error && <Problem text={td(model.error)} />}
    </>
  )
}
