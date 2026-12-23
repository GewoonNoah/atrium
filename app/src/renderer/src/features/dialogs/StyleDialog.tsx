import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import type { StyleCount, WritingStyle } from '@/api/types'
import { displayName } from '@/lib/files'
import { t } from '@/lib/i18n'
import { Buttons, Loading, Modal, closeDialog, useAction, useConversationByKey } from './kit'

/** With fewer messages than this it says little; the core then gives agents the general style too. */
const ENOUGH = 20
const MAX_NOTE = 1500
const LANGUAGES: Record<string, string> = {
  nl: 'Dutch',
  en: 'English',
  de: 'German',
  fr: 'French',
}

/** How the person writes, in one chat or in general, and what agents should know about it. */
export function StyleDialog({ chatKey }: { chatKey?: string }) {
  const conversation = useConversationByKey(chatKey ?? '')
  const chatId = conversation?.chatIds[0]
  const [found, setFound] = useState<WritingStyle | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const { busy, error, setError, run } = useAction()

  useEffect(() => {
    if (chatKey && !chatId) return
    let alive = true
    getClient()
      .writingStyle(chatId)
      .then((s) => alive && setFound(s))
      .catch(() => alive && setError('Could not load this. Close it and try again.'))
    return () => {
      alive = false
    }
  }, [chatKey, chatId, setError])

  const save = (): void =>
    void run(async () => {
      if (note !== null && note.trim() !== found?.note)
        await getClient().saveWritingStyle(note.trim(), chatId)
      closeDialog()
    })

  return (
    <Modal
      label="Your writing style"
      title="Your writing style"
      sub={conversation ? `In ${displayName(conversation.title)}` : 'In all your chats'}
      width={500}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={<Buttons onClose={closeDialog} label="Save" busy={busy} disabled={!found} />}
    >
      {!found && !error && <Loading />}
      {found && (
        <>
          {found.style.messages < ENOUGH && (
            <p className="dlg-note">
              There are few messages of yours here. Agents then also look at how you write in your
              other chats.
            </p>
          )}
          {found.style.messages > 0 && <Facts found={found} />}
          <label className="dlg-field">
            <span className="dlg-label">What agents should know about how you write</span>
            <textarea
              className="input dlg-textarea"
              rows={4}
              maxLength={MAX_NOTE}
              value={note ?? found.note}
              placeholder="For example: informal, no emoji, never “kind regards”"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <p className="dlg-meta">
            Atrium counts this on your computer. AI agents that may read your messages use it when
            they write for you. What an agent wrote does not count.
          </p>
        </>
      )}
    </Modal>
  )
}

const listed = (counts: StyleCount[]): string => counts.map((c) => c.text).join(', ')

function Facts({ found: { style: s } }: { found: WritingStyle }) {
  const facts: [string, string][] = [
    ['Messages', String(s.messages)],
    [
      'Language',
      s.languages.map((l) => `${t(LANGUAGES[l.text] ?? l.text)} ${l.count}%`).join(', '),
    ],
    ['Length', `Usually ${s.words} words, seldom more than ${s.long}`],
    ['Messages in a row', String(s.per_turn)],
    ['Starts with a capital letter', `${s.capital}%`],
    ['Ends with a full stop', `${s.period}%`],
    ['With an exclamation mark', `${s.exclamation}%`],
    ['With emoji', s.emoji.length ? `${s.emoji_share}% · ${listed(s.emoji)}` : `${s.emoji_share}%`],
    ['Often starts with', listed(s.openings)],
    ['Short answers', listed(s.often)],
    ['Shorthand', listed(s.shorthand)],
  ]
  return (
    <>
      <dl className="style-facts">
        {facts.map(
          ([name, value]) =>
            value && (
              <div key={name}>
                <dt>{t(name)}</dt>
                <dd>{value}</dd>
              </div>
            ),
        )}
      </dl>
      {s.examples.length > 0 && (
        <details className="style-examples">
          <summary>Examples that agents see</summary>
          {s.examples.map((e, i) => (
            <div key={i} className="dlg-quote">
              {e.before && <span dir="auto">{e.before}</span>}
              {e.sent.map((text, n) => (
                <b key={n} dir="auto">
                  {text}
                </b>
              ))}
            </div>
          ))}
        </details>
      )}
    </>
  )
}
