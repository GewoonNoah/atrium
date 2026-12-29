import { useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { MailTemplate } from '@/api/mail'
import { uiLanguage } from '@/lib/i18n'
import type { Language } from '@shared/languages'
import { useStore } from '@/store'
import { insertText } from '../thread-parts/typing'
import { Buttons, Modal, closeDialog, useAction } from '../dialogs/kit'
import { mailTextsChanged } from './templates'

/** The fields as somebody writes them; the core knows them in English, Dutch and German. */
const NAMES: Partial<Record<Language, string[]>> & { en: string[] } = {
  en: ['{first name}', '{name}', '{date}', '{day}', '{my name}'],
  nl: ['{voornaam}', '{naam}', '{datum}', '{dag}', '{mijn naam}'],
  de: ['{Vorname}', '{Name}', '{Datum}', '{Tag}', '{mein Name}'],
}
const FIELDS = NAMES[uiLanguage] ?? NAMES.en

export function TemplateDialog({ start }: { start: Partial<MailTemplate> }) {
  const [name, setName] = useState(start.name ?? '')
  const [subject, setSubject] = useState(start.subject ?? '')
  const [text, setText] = useState(start.text ?? '')
  const area = useRef<HTMLTextAreaElement>(null)
  const { busy, error, run } = useAction()
  const save = (): void =>
    void run(async () => {
      await getClient().mail.saveTemplate({ id: start.id, name: name.trim(), subject, text })
      mailTextsChanged()
      closeDialog()
      useStore.getState().showToast('Template saved', { tone: 'done' })
    })
  const title = start.id ? 'Change template' : 'New template'
  return (
    <Modal
      label={title}
      title={title}
      sub="Type / at the start of a line in a mail to use it."
      width={560}
      onClose={closeDialog}
      onSubmit={save}
      busy={busy}
      error={error}
      foot={
        <Buttons
          onClose={closeDialog}
          label="Save"
          busy={busy}
          busyLabel="Saving…"
          disabled={!name.trim() || !(subject + text).trim()}
        />
      }
    >
      <label className="mail-form-field">
        <span className="dlg-label">Name</span>
        <input
          className="input"
          data-autofocus
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="mail-form-field">
        <span className="dlg-label">Subject (optional)</span>
        <input
          className="input"
          value={subject}
          maxLength={500}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <label className="mail-form-field">
        <span className="dlg-label">Text</span>
        <textarea
          ref={area}
          className="input dlg-textarea"
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="mail-kinds" role="group" aria-label="Fields that fill themselves in">
        {FIELDS.map((f) => (
          <button
            key={f}
            type="button"
            title="Put this field in the text"
            onClick={() => area.current && insertText(area.current, f)}
          >
            {f}
          </button>
        ))}
      </div>
    </Modal>
  )
}
