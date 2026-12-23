import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { wordsOf } from '@/lib/mailRules'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem, Row } from './kit'

/** Words that notify in every chat, also a muted one. The core has them, so a phone hears them too. */
export function AlertWords() {
  const version = useStore((s) => s.rulesVersion)
  const [words, setWords] = useState<string[] | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getClient()
      .alertWords()
      .then(
        (list) => live && setWords(list),
        (e: unknown) => live && setError(errorMessage(e)),
      )
    return () => {
      live = false
    }
  }, [version])

  const save = (next: string[]): Promise<boolean> =>
    getClient()
      .setAlertWords(next)
      .then(
        (list) => {
          setWords(list)
          setError(null)
          return true
        },
        (e: unknown) => {
          setError(errorMessage(e))
          return false
        },
      )
  const add = (): void => {
    const more = wordsOf(text)
    if (more.length === 0 || !words) return
    void save([...words, ...more]).then((ok) => ok && setText(''))
  }

  return (
    <Group title="Words">
      <Row
        id="alert-words"
        title="Words that always notify"
        hint="Your name, a customer or “outage”: a message with one of these notifies you, also in a chat that is muted, archived or low priority. Only whole words count. While notifications are paused it stays quiet."
        stacked
      >
        <form
          className="alert-words"
          onSubmit={(e) => {
            e.preventDefault()
            add()
          }}
        >
          <input
            className="input"
            value={text}
            maxLength={400}
            placeholder="Type a word and press Enter"
            aria-label="Word to add"
            disabled={!words}
            onChange={(e) => setText(e.target.value)}
          />
          <button type="submit" className="btn" disabled={!words || !text.trim()}>
            Add
          </button>
        </form>
        {!!words?.length && (
          <ul className="chips-row alert-word-list" aria-label="Words that always notify">
            {words.map((w) => (
              <li key={w} className="chip">
                <bdi>{w}</bdi>
                <button
                  type="button"
                  aria-label={`Remove ${w}`}
                  onClick={() => void save(words.filter((x) => x !== w))}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {error && <Problem text={error} />}
      </Row>
    </Group>
  )
}
