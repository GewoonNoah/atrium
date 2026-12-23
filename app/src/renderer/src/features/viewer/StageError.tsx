interface Props {
  text: string
  onRetry?: () => void
  onSave?: () => void
}

/** What takes the place of something that does not show, with what you can still do. */
export function StageError({ text, onRetry, onSave }: Props) {
  return (
    <div className="lightbox-stage">
      <div className="viewer-card" role="alert">
        <p>{text}</p>
        <div className="viewer-card-actions">
          {onRetry && (
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          )}
          {onSave && (
            <button type="button" className="btn" onClick={onSave}>
              Save
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
