import { Check, Copy, Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { getClient } from '@/api/session'
import type { SyncStepSecret, SyncTwoStep } from '@/api/types'
import { isWebVersion } from '@/lib/web'
import { Modal, useAction } from '../dialogs/kit'
import { QrImage } from '../settings-parts/connect/Steps'
import { Group, Row } from '../settings-parts/kit'
import { CodeInput } from './CodeInput'

const DIGITS = 6
/** From here on the row asks for new backup codes. */
const FEW = 3

/** Two-step verification of the account. A browser shows how it is; only the app changes it. */
export function TwoStep({ load }: { load: () => Promise<SyncTwoStep> }) {
  const [state, setState] = useState<SyncTwoStep | null>(null)
  const [secret, setSecret] = useState<SyncStepSecret | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [ending, setEnding] = useState(false)
  const { busy, error, run } = useAction()
  const from = useRef(load)
  const refresh = (): Promise<void> => from.current().then(setState, () => undefined)
  useEffect(() => void refresh(), [])

  if (!state?.available) return null
  const left = state.backup_left
  const shown = (list: string[]): void => {
    setSecret(null)
    setCodes(list)
    void refresh()
  }
  return (
    <Group title="Two-step verification">
      <Row
        title={state.on ? 'Two-step verification is on' : 'Two-step verification is off'}
        hint={
          state.on
            ? 'Signing in with a password or your recovery key also takes a code of your authenticator app. A passkey, or approving on another computer, takes no code.'
            : 'Ask for a code of an authenticator app on your phone too. Somebody who has your password or recovery key then still cannot sign in.'
        }
      >
        {!isWebVersion &&
          (state.on ? (
            <button className="btn" type="button" disabled={busy} onClick={() => setEnding(true)}>
              Turn off…
            </button>
          ) : (
            <button
              className="btn primary"
              type="button"
              disabled={busy}
              onClick={() => void run(async () => setSecret(await getClient().syncTwoStepSecret()))}
            >
              Turn on
            </button>
          ))}
      </Row>
      {state.on && !isWebVersion && (
        <Row
          title="Backup codes"
          hint={
            <span className={left < FEW ? 'warn' : undefined}>
              {left === 1
                ? '1 code left, for when you do not have your phone.'
                : `${left} codes left, for when you do not have your phone.`}
            </span>
          }
        >
          <button
            className="btn"
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => shown((await getClient().syncTwoStepCodes()).codes))
            }
          >
            Make new codes
          </button>
        </Row>
      )}
      {isWebVersion && (
        <Row title="Change it in the app" hint="Open Atrium on your computer for that." />
      )}
      {error && (
        <p className="sproblem" role="alert">
          {error}
        </p>
      )}
      {secret && <Setup secret={secret} onClose={() => setSecret(null)} onDone={shown} />}
      {codes && <Codes codes={codes} onClose={() => setCodes(null)} />}
      {ending && (
        <TurnOff
          onClose={() => {
            setEnding(false)
            void refresh()
          }}
        />
      )}
    </Group>
  )
}

function Setup({
  secret,
  onClose,
  onDone,
}: {
  secret: SyncStepSecret
  onClose: () => void
  onDone: (codes: string[]) => void
}) {
  const [code, setCode] = useState('')
  const { busy, error, setError, run } = useAction()
  const turnOn = (value: string): void =>
    void run(async () => {
      try {
        onDone((await getClient().syncTwoStepOn(secret.secret, value)).codes)
      } catch (e) {
        setCode('')
        throw e
      }
    })
  return (
    <Modal
      label="Two-step verification"
      title="Scan this with your authenticator app"
      sub="For example Google Authenticator, Microsoft Authenticator or 1Password. Then type the code it shows."
      width={420}
      onClose={onClose}
      onSubmit={() => {
        if (code.length === DIGITS) turnOn(code)
      }}
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" type="submit" disabled={busy || code.length !== DIGITS}>
            Turn on
          </button>
        </>
      }
    >
      <div className="qr-box">
        <QrImage data={secret.uri} />
      </div>
      <p className="dlg-hint">
        Cannot scan it? Type this key in the app:{' '}
        <code className="sync-secret">{secret.secret.match(/.{1,4}/g)?.join(' ')}</code>
      </p>
      <CodeInput
        length={DIGITS}
        value={code}
        disabled={busy}
        onChange={(v) => {
          setCode(v)
          setError(null)
        }}
        onComplete={turnOn}
      />
    </Modal>
  )
}

/** The backup codes, shown once. */
function Codes({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const text = codes.join('\n')
  const copy = (): void => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true)
        setSaved(true)
      },
      () => setError('Could not copy. Select the codes and copy them by hand.'),
    )
  }
  const save = (): void => {
    const url = URL.createObjectURL(
      new Blob([`Atrium backup codes\n\n${text}\n`], { type: 'text/plain' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'atrium-backup-codes.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setSaved(true)
  }
  return (
    <Modal
      label="Backup codes"
      title="Save your backup codes"
      sub="Each code signs you in once when you do not have your phone. They are shown only now, and older codes stopped working."
      width={420}
      onClose={onClose}
      onSubmit={onClose}
      error={error}
      foot={
        <button className={saved ? 'btn primary' : 'btn'} type="submit">
          <Check size={14} aria-hidden="true" /> I saved them
        </button>
      }
    >
      <div className="sync-key sync-backup" aria-label="Backup codes" role="group">
        {codes.map((c) => (
          <code key={c}>{c}</code>
        ))}
      </div>
      <div className="sync-actions">
        <button className="btn" type="button" onClick={copy}>
          <Copy size={14} aria-hidden="true" /> {copied ? 'Copied' : 'Copy'}
        </button>
        <button className="btn" type="button" onClick={save}>
          <Download size={14} aria-hidden="true" /> Save as file
        </button>
      </div>
    </Modal>
  )
}

function TurnOff({ onClose }: { onClose: () => void }) {
  const { busy, error, run } = useAction()
  return (
    <Modal
      label="Turn off two-step verification"
      title="Turn off two-step verification?"
      sub="Your password or recovery key is then enough again to sign in. Your backup codes stop working."
      width={420}
      onClose={onClose}
      onSubmit={() =>
        void run(async () => {
          await getClient().syncTwoStepOff()
          onClose()
        })
      }
      busy={busy}
      error={error}
      foot={
        <>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="btn danger" type="submit" disabled={busy}>
            Turn off
          </button>
        </>
      }
    >
      {null}
    </Modal>
  )
}
