import { useMemo, useState } from 'react'
import type { Edit } from '@/api/types'
import { usePhone } from '@/hooks/useNarrow'
import { textDiff, type Piece } from '@/lib/textDiff'
import { formatClock, formatDayLabel } from '@/lib/time'
import { Segmented } from '../settings-parts/kit'

const SHOWN = ['changes', 'old', 'new'] as const
type Shown = (typeof SHOWN)[number]

/**
 * Every edit of a message, newest first, with what changed marked: the text before and after next
 * to each other. A phone has no room for that. There it is one text with what went and what came,
 * and a switch that puts the old or the new text in the same place.
 */
export function Versions({ edits, text }: { edits: Edit[]; text: string }) {
  const phone = usePhone()
  const [shown, setShown] = useState<Shown>('changes')
  const steps = useMemo(() => {
    const list = [...edits].sort((a, b) => a.replaced_at - b.replaced_at)
    return list
      .map((edit, i) => ({
        at: edit.replaced_at,
        pieces: textDiff(edit.text, list[i + 1]?.text ?? text),
      }))
      .reverse()
  }, [edits, text])

  const now = Date.now()
  return (
    <div className="versions">
      {phone && (
        <div className="versions-switch">
          <Segmented<Shown>
            label="What to show"
            value={shown}
            options={[
              { value: 'changes', label: 'Changes' },
              { value: 'old', label: 'Old text' },
              { value: 'new', label: 'New text' },
            ]}
            onChange={setShown}
          />
        </div>
      )}
      <ol>
        {steps.map(({ at, pieces }, i) => (
          <li key={i}>
            <p className="dlg-meta">
              Edited {formatDayLabel(at, now)} at {formatClock(at)}
            </p>
            {!phone ? (
              <div className="versions-sides">
                <section>
                  <h3>Old text</h3>
                  <Text pieces={pieces} shown="old" />
                </section>
                <section>
                  <h3>New text</h3>
                  <Text pieces={pieces} shown="new" />
                </section>
              </div>
            ) : (
              // On top of each other: the switch stays under your thumb and the words in their place.
              <div className="versions-stack">
                {SHOWN.map((what) => (
                  <Text key={what} pieces={pieces} shown={what} hidden={what !== shown} />
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Text({ pieces, shown, hidden }: { pieces: Piece[]; shown: Shown; hidden?: boolean }) {
  const list = pieces.filter(
    (p) => p.kind === 'same' || shown !== (p.kind === 'gone' ? 'new' : 'old'),
  )
  const both = shown === 'changes'
  // Written again from start to end: the old text above the new one, not one after the other.
  const apart = both && list.length > 1 && list.every((p) => p.kind !== 'same')
  return (
    <p
      className={`versions-text${both ? ' with-both' : ''}${apart ? ' apart' : ''}${hidden ? ' off' : ''}`}
      aria-hidden={hidden}
    >
      {list.length === 0 && <span className="dlg-meta">No text</span>}
      {list.map((p, i) => {
        if (p.kind === 'same') return <span key={i}>{p.text}</span>
        const Mark = p.kind === 'gone' ? 'del' : 'ins'
        // A line break has no width of its own to colour.
        return <Mark key={i}>{/^\s*\n\s*$/.test(p.text) ? `↵${p.text}` : p.text}</Mark>
      })}
    </p>
  )
}
