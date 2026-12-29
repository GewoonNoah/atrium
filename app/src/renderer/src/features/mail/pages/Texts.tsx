import { ImagePlus, MailCheck, Pencil, Plus, Trash2, Type } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { Mailbox, MailPicture, MailSignature, MailTemplate } from '@/api/mail'
import { writesHere } from '@/lib/mail'
import { signatureHtml } from '@/lib/mailRich'
import { PICTURE_WIDTHS, fitPictures, readPicture } from '@/lib/signaturePicture'
import { useStore } from '@/store'
import { errorMessage, useAction } from '../../dialogs/kit'
import { BoxMark } from '../BoxMark'
import { SignatureEditor } from '../SignatureEditor'
import { SignatureFrame } from '../SignatureFrame'
import { mailTextsChanged } from '../templates'
import { Line, LineTool, Page, PageState, Section, useMailData } from './kit'

export default function Texts() {
  const templates = useMailData(() => getClient().mail.templates())
  const boxes = useStore((s) => s.mail.boxes)
  const { openDialog } = useStore.getState()
  return (
    <Page title="Signatures and templates" sub="Text that you do not want to type again.">
      <Section title="Signatures">
        <ul className="mail-lines">
          {boxes.map((b) => (
            <Signature key={b.id} box={b} />
          ))}
        </ul>
      </Section>
      <Section
        title="Templates"
        action={
          <button className="btn" onClick={() => openDialog({ type: 'mail-template', start: {} })}>
            <Plus size={15} aria-hidden="true" /> New template
          </button>
        }
      >
        <PageState from={templates} />
        {templates.data?.length === 0 && (
          <p className="mail-page-note">
            No templates yet. Make one for an answer that you give more often.
          </p>
        )}
        <ul className="mail-lines">
          {templates.data?.map((t) => (
            <Template key={t.id} t={t} />
          ))}
        </ul>
      </Section>
    </Page>
  )
}

function Template({ t }: { t: MailTemplate }) {
  const { openDialog } = useStore.getState()
  return (
    <Line
      title={t.name}
      sub={[t.subject, t.text.replace(/\s+/g, ' ')].filter(Boolean).join(' · ')}
      onOpen={() => openDialog({ type: 'mail-template', start: t })}
    >
      <LineTool
        icon={Trash2}
        label={`Remove ${t.name}`}
        onClick={() =>
          openDialog({
            type: 'confirm',
            title: `Remove the template ${t.name}?`,
            text: 'Mail that you wrote with it stays as it is.',
            action: 'Remove',
            danger: true,
            run: async () => {
              await getClient().mail.removeTemplate(t.id)
              mailTextsChanged()
            },
          })
        }
      />
    </Line>
  )
}

function Signature({ box }: { box: Mailbox }) {
  const [saved, setSaved] = useState<MailSignature | null>(null)
  const [text, setText] = useState('')
  const [picture, setPicture] = useState<MailPicture | null>(null)
  /** What the editor starts with, while it is open. */
  const [editing, setEditing] = useState<string | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const { busy, error, setError, run } = useAction()
  const take = (now: MailSignature): void => {
    setSaved(now)
    setText(now.text)
    setPicture(now.picture ?? null)
  }
  // The next mail that is written gets this one.
  useEffect(() => {
    if (saved) useStore.getState().tookSignature(box.id, saved)
  }, [box.id, saved])
  useEffect(() => {
    let live = true
    getClient()
      .mail.signature(box.id)
      .then(
        (now) => live && take(now),
        (e: unknown) => live && setError(errorMessage(e, 'This could not be loaded')),
      )
    return () => {
      live = false
    }
  }, [box.id, setError])
  const samePicture =
    picture?.data === saved?.picture?.data && picture?.width === saved?.picture?.width
  const save = (): void =>
    void run(async () => {
      const now = await getClient().mail.setSignature(box.id, {
        text: text.trimEnd(),
        ...(samePicture ? {} : { picture }),
      })
      take(now)
      useStore.getState().showToast('Signature saved', { tone: 'done' })
    })
  /** Says that it was saved, with a way back to how it was. */
  const savedOver = (old: MailSignature | null): void =>
    useStore.getState().showToast('Signature saved', {
      // An older core cannot get the formatting back.
      undo:
        old?.formatted && !old.editable
          ? undefined
          : () =>
              void run(async () =>
                take(
                  await getClient().mail.setSignature(
                    box.id,
                    old?.html
                      ? { html: old.html }
                      : { formatted: false, text: old?.text ?? '', picture: old?.picture ?? null },
                  ),
                ),
              ),
    })
  const fromSent = (): void =>
    void run(async () => {
      take(await getClient().mail.signatureFromSent(box.id))
      savedOver(saved)
    })
  const saveRich = (html: string): void =>
    void run(async () => {
      take(await getClient().mail.setSignature(box.id, { html: await fitPictures(html) }))
      setEditing(null)
      savedOver(saved)
    })
  const edit = saved?.editable && (
    <button
      className="btn"
      disabled={busy}
      onClick={() => {
        setError(null)
        setEditing(signatureHtml(saved.formatted ? saved : { text, picture: picture ?? undefined }))
      }}
    >
      <Pencil size={15} aria-hidden="true" />
      {saved.formatted ? 'Edit signature' : 'Edit with formatting'}
    </button>
  )
  const plain = (): void =>
    void run(async () => {
      take(await getClient().mail.setSignature(box.id, { formatted: false }))
      savedOver(saved)
    })
  const choose = (file?: File): void =>
    void run(async () => {
      if (file) setPicture(await readPicture(file))
    })
  const changed = saved !== null && (text.trimEnd() !== saved.text || !samePicture)
  const widths = [...new Set([...PICTURE_WIDTHS, picture?.width ?? 400])].sort((a, b) => a - b)
  return (
    <li className="mail-line mail-sign">
      <BoxMark box={box} size={34} />
      <div>
        <label htmlFor={`sign-${box.id}`}>
          <b>{box.name}</b> <span>{box.email}</span>
        </label>
        {editing !== null ? (
          <SignatureEditor
            html={editing}
            label={`Signature of ${box.name}`}
            busy={busy}
            onError={setError}
            onSave={saveRich}
            onCancel={() => {
              setError(null)
              setEditing(null)
            }}
          />
        ) : saved?.formatted ? (
          <>
            <SignatureFrame key={saved.html ?? saved.text} mailboxId={box.id} html={saved.html} />
            <div className="mail-sign-picture">
              {edit}
              {writesHere(box) && (
                <button className="btn" disabled={busy} onClick={fromSent}>
                  <MailCheck size={15} aria-hidden="true" /> Use the one from my sent mail
                </button>
              )}
              <button className="btn" disabled={busy} onClick={plain}>
                <Type size={15} aria-hidden="true" /> Use plain text
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea
              id={`sign-${box.id}`}
              className="input dlg-textarea"
              rows={Math.min(8, Math.max(2, text.split('\n').length))}
              disabled={saved === null}
              placeholder="No signature"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="mail-sign-picture">
              {picture && (
                <img
                  src={`data:${picture.type};base64,${picture.data}`}
                  alt={picture.name}
                  width={picture.width}
                />
              )}
              <button
                className="btn"
                disabled={saved === null || busy}
                onClick={() => picker.current?.click()}
              >
                <ImagePlus size={15} aria-hidden="true" />
                {picture ? 'Another picture…' : 'Add a logo or photo…'}
              </button>
              {picture && (
                <>
                  <select
                    className="input"
                    aria-label="Width of the picture"
                    value={picture.width}
                    onChange={(e) => setPicture({ ...picture, width: Number(e.target.value) })}
                  >
                    {widths.map((w) => (
                      <option key={w} value={w}>
                        {`${w} pixels wide`}
                      </option>
                    ))}
                  </select>
                  <button className="btn" onClick={() => setPicture(null)}>
                    Remove picture
                  </button>
                </>
              )}
              {edit}
              {writesHere(box) && (
                <button className="btn" disabled={saved === null || busy} onClick={fromSent}>
                  <MailCheck size={15} aria-hidden="true" /> Use the one from my sent mail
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
          </>
        )}
        {box.kind === 'web' && (
          <p className="mail-page-note">
            {writesHere(box)
              ? 'Comes under the mail that you write in Atrium. Without one here, Outlook puts its own under it.'
              : 'For drafts that an AI agent writes here, when the web mail adds no signature itself.'}
          </p>
        )}
        {error && (
          <p className="warn" role="alert">
            {error}
          </p>
        )}
      </div>
      {!saved?.formatted && editing === null && (
        <button className="btn" disabled={!changed || busy} onClick={save}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      )}
    </li>
  )
}
