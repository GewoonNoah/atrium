import { Pencil, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { newTxnId } from '@/lib/id'
import { UNDO_SECONDS, snippetName, type Snippet } from '@/lib/prefs'
import { useStore } from '@/store'
import { showCombo } from '@/lib/hotkeys'
import { SecretRow, useCanSaveKeys } from './Extras'
import { Group, Problem, Row, Segmented, Switch } from './kit'

const UNDO = UNDO_SECONDS.map((v) => ({ value: v, label: v === 0 ? 'Off' : `${v} s` }))

export function WritingSettings() {
  const undoSend: number = useStore((s) => s.prefs.undoSend)
  const enterSends = useStore((s) => s.prefs.enterSends)
  const formatBar = useStore((s) => s.prefs.formatBar)
  const spellcheck = useStore((s) => s.prefs.spellcheck)
  const smileys = useStore((s) => s.prefs.smileys)
  const cleanLinks = useStore((s) => s.prefs.cleanLinks)
  const { setPref } = useStore.getState()
  const secrets = useCanSaveKeys()
  return (
    <>
      <Group title="Message field">
        <Row
          id="enter-sends"
          title="Send with"
          hint={
            enterSends === 'enter'
              ? 'Shift and Enter starts a new line.'
              : 'Enter starts a new line.'
          }
        >
          <Segmented
            label="Send with"
            value={enterSends}
            options={[
              { value: 'enter', label: showCombo('enter') },
              { value: 'mod', label: showCombo('mod+enter') },
            ]}
            onChange={(v) => setPref('enterSends', v)}
          />
        </Row>
        <Switch
          id="format-bar"
          title="Formatting buttons"
          hint="Bold, italic and more appear when you select text in the message field."
          checked={formatBar}
          onChange={(v) => setPref('formatBar', v)}
        />
        <Switch
          id="spellcheck"
          title="Check spelling"
          checked={spellcheck}
          onChange={(v) => setPref('spellcheck', v)}
        />
        <Switch
          id="smileys"
          title="Turn smileys into emoji"
          hint="Type :) and a space for 🙂."
          checked={smileys}
          onChange={(v) => setPref('smileys', v)}
        />
        <Switch
          id="clean-links"
          title="Clean links"
          brief
          hint="A link you paste loses the parts that only tell a site who clicked it, such as utm_source and fbclid. The link still works."
          checked={cleanLinks}
          onChange={(v) => setPref('cleanLinks', v)}
        />
        <Row
          id="undo-send"
          title="Undo send"
          hint="Messages wait this long before they go out, so you can take one back."
        >
          <Segmented
            label="Undo send"
            value={undoSend}
            options={UNDO}
            onChange={(v) => useStore.getState().setPref('undoSend', v)}
          />
        </Row>
      </Group>
      <Snippets />
      <Group title="GIFs and style">
        <Row
          id="writing-style"
          title="Your writing style"
          brief
          hint="How you write, so that an AI agent can write the way you do. In the menu of a chat, More, you see it for that chat."
        >
          <button
            type="button"
            className="btn"
            onClick={() => useStore.getState().openDialog({ type: 'style' })}
          >
            Show
          </button>
        </Row>
        {secrets ? (
          <SecretRow
            id="giphy-key"
            name="giphy"
            title="Giphy key"
            hint="Lets you search GIFs from the message field. Optional: without a key the GIF button stays hidden."
          />
        ) : (
          <Row id="giphy-key" title="Giphy key" hint="Adding a key needs the desktop app." />
        )}
      </Group>
    </>
  )
}

function Snippets() {
  const snippets = useStore((s) => s.prefs.snippets)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const save = (next: Snippet[]): void => useStore.getState().setPref('snippets', next)
  const remove = (s: Snippet): void => {
    save(snippets.filter((x) => x.id !== s.id))
    useStore.getState().showToast(`Removed ${s.name}`, {
      undo: () => save([...useStore.getState().prefs.snippets, s]),
    })
  }

  return (
    <Group
      title="Snippets"
      hint="Type a slash and the name in the message field to insert it, for example /thanks."
    >
      {snippets.map((s) =>
        editing === s.id ? (
          <SnippetForm
            key={s.id}
            snippet={s}
            others={snippets.filter((x) => x.id !== s.id)}
            onCancel={() => setEditing(null)}
            onSave={(v) => {
              save(snippets.map((x) => (x.id === s.id ? v : x)))
              setEditing(null)
            }}
          />
        ) : (
          <div className="srow account" key={s.id}>
            <div className="srow-text">
              <b>/{s.name}</b>
              <span className="truncate">{s.text.replace(/\s+/g, ' ')}</span>
            </div>
            <div className="srow-actions">
              <button
                type="button"
                className="icon-btn"
                aria-label={`Edit ${s.name}`}
                onClick={() => setEditing(s.id)}
              >
                <Pencil size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove ${s.name}`}
                onClick={() => remove(s)}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ),
      )}
      {editing === 'new' ? (
        <SnippetForm
          snippet={{ id: newTxnId(), name: '', text: '' }}
          others={snippets}
          onCancel={() => setEditing(null)}
          onSave={(v) => {
            save([...snippets, v])
            setEditing(null)
          }}
        />
      ) : (
        <div className="srow srow-foot" id="s-snippets">
          <button type="button" className="btn" onClick={() => setEditing('new')}>
            <Plus size={15} /> Add snippet
          </button>
        </div>
      )}
    </Group>
  )
}

function SnippetForm({
  snippet,
  others,
  onSave,
  onCancel,
}: {
  snippet: Snippet
  others: Snippet[]
  onSave: (s: Snippet) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(snippet.name)
  const [text, setText] = useState(snippet.text)
  const clean = snippetName(name)
  const clash = others.some((o) => o.name === clean)
  const valid = clean !== '' && text.trim() !== '' && !clash
  const submit = (): void => {
    if (valid) onSave({ ...snippet, name: clean, text: text.trim() })
  }
  return (
    <form
      className="srow stacked snippet-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <label>
        <span>Name</span>
        <input
          className="input"
          autoFocus
          value={name}
          maxLength={30}
          placeholder="thanks"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label>
        <span>Text</span>
        <textarea
          className="input dlg-textarea"
          rows={3}
          value={text}
          placeholder="Thanks, that works for me!"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') submit()
          }}
        />
      </label>
      {clash && <Problem text="You already have a snippet with this name." />}
      <div className="dlg-inline-actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!valid}>
          Save
        </button>
      </div>
    </form>
  )
}
