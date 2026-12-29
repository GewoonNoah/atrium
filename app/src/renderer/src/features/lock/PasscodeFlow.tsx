import { CircleAlert, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AuthCard } from '@/features/sync/authKit'
import {
  changePasscode,
  checkPasscode,
  type Digits,
  MIN_LENGTH,
  newRecoveryCode,
  removePasscode,
  setPasscode,
  useLock,
} from '@/lib/appLock'
import { trapTab } from '@/lib/focusTrap'
import { useStore } from '@/store'
import { useAction } from '../dialogs/kit'
import { copyText } from '../messageActions'
import { Segmented } from '../settings-parts/kit'
import { LockPage } from './LockPage'
import { SecretField } from './SecretField'

export type PasscodeTask = 'set' | 'change' | 'off'
type Step = 'old' | 'new' | 'again' | 'code'

const KINDS: { value: Digits; label: string }[] = [
  { value: 4, label: '4 digits' },
  { value: 6, label: '6 digits' },
  { value: 0, label: 'Own choice' },
]

const LABEL: Record<PasscodeTask, string> = {
  set: 'Set a passcode',
  change: 'Change passcode',
  off: 'Turn off the passcode',
}

/** Sets, changes or turns off the passcode, with one thing to do at a time. */
export function PasscodeFlow({ task, onClose }: { task: PasscodeTask; onClose: () => void }) {
  const now = useLock((s) => s.digits)
  const [step, setStep] = useState<Step>(task === 'set' ? 'new' : 'old')
  const [kind, setKind] = useState<Digits>(task === 'set' ? 6 : now)
  const [text, setText] = useState('')
  const [old, setOld] = useState('')
  const [chosen, setChosen] = useState('')
  const [code] = useState(newRecoveryCode)
  const { busy, error, setError, run } = useAction()
  const field = useRef<HTMLInputElement>(null)
  const page = useRef<HTMLDivElement>(null)
  const digits = step === 'old' ? now : kind

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true })
    }
  }, [])
  // Ready to type at every step, and again after a mistake.
  useEffect(() => {
    if (busy) return
    const target =
      field.current ?? page.current?.querySelector<HTMLElement>('button[type="submit"]')
    target?.focus()
  }, [step, kind, busy])

  const go = (to: Step): void => {
    setStep(to)
    setText('')
  }
  const done = (says: string): void => {
    onClose()
    useStore.getState().showToast(says, { tone: 'done' })
  }

  const next = (typed: string): void => {
    setError(null)
    if (step === 'old')
      return void run(async () => {
        const right = await (task === 'off' ? removePasscode(typed) : checkPasscode(typed)).finally(
          () => setText(''),
        )
        if (!right) throw new Error('That is not your passcode.')
        if (task === 'off') return done('Atrium no longer asks for a passcode')
        setOld(typed)
        go('new')
      })
    if (step === 'new') {
      if (digits > 0 && typed.length < digits) return setError('Fill in every digit.')
      if ([...typed].length < MIN_LENGTH) return setError(`Use at least ${MIN_LENGTH} characters.`)
      setChosen(typed)
      return go('again')
    }
    if (step === 'again') {
      if (typed !== chosen) {
        // The mistake can be in the first one too.
        go('new')
        return setError('The two passcodes are not the same.')
      }
      // The code comes first and the lock after it, so nobody has a lock without having seen it.
      if (task === 'set') return go('code')
      return void run(async () => {
        if (!(await changePasscode(old, typed, kind))) throw new Error('That is not your passcode.')
        done('Passcode changed')
      })
    }
    void run(async () => {
      await setPasscode(chosen, code, kind)
      done('Atrium now asks for your passcode')
    })
  }

  const back = (): void => {
    setError(null)
    if (step === 'again') go('new')
    else if (step === 'code') go('again')
    else onClose()
  }

  const problem = error && (
    <p className="sproblem" role="alert">
      <CircleAlert size={14} aria-hidden="true" /> {error}
    </p>
  )

  const texts: Record<Step, [title: string, sub: string]> = {
    old:
      task === 'off'
        ? ['Turn off the passcode?', 'Whoever uses this device can then open Atrium.']
        : ['Change passcode', 'First type the passcode you have now.'],
    new:
      task === 'set'
        ? [
            'Set a passcode',
            'You type it to see your chats. Six digits are harder to guess than four, and a sentence of your own is harder still.',
          ]
        : ['New passcode', 'Your recovery code stays the same.'],
    again: ['Type it once more', 'So that you are sure of what you chose.'],
    code: [
      'Keep this code',
      'With it you get back in when you forget your passcode. Atrium shows it only now. Keep it somewhere else than on this device, such as in your password manager.',
    ],
  }
  const [title, sub] = texts[step]

  return createPortal(
    <div
      ref={page}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
        else trapTab(e, page.current)
      }}
    >
      <LockPage label={LABEL[task]} setting>
        <AuthCard key={step} title={title} sub={sub} onBack={busy ? undefined : back}>
          <form
            className="sync-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) next(text)
            }}
          >
            {step === 'code' ? (
              <>
                <code className="passcode-code" aria-label="Your recovery code">
                  {code}
                </code>
                {problem}
                <button type="button" className="btn" onClick={() => copyText(code)}>
                  <Copy size={16} aria-hidden="true" /> Copy
                </button>
                <button type="submit" className="btn primary" disabled={busy}>
                  {busy ? 'Turning on…' : 'I kept it, turn on'}
                </button>
              </>
            ) : (
              <>
                {step === 'new' && (
                  <Segmented
                    label="Kind of passcode"
                    value={kind}
                    options={KINDS}
                    onChange={(value) => {
                      setKind(value)
                      setText('')
                      setError(null)
                    }}
                  />
                )}
                <SecretField
                  ref={field}
                  digits={digits}
                  value={text}
                  label={step === 'old' ? 'Passcode you have now' : title}
                  wrong={!!error}
                  busy={busy}
                  onChange={(value) => {
                    setText(value)
                    setError(null)
                  }}
                  onFull={next}
                >
                  {problem}
                </SecretField>
                {digits === 0 && (
                  <button type="submit" className="btn primary" disabled={busy || !text}>
                    {task === 'off' ? 'Turn off' : 'Next'}
                  </button>
                )}
              </>
            )}
          </form>
        </AuthCard>
      </LockPage>
    </div>,
    document.body,
  )
}
