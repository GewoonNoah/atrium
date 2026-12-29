import {
  AppWindow,
  CircleAlert,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  LockKeyhole,
  RefreshCw,
} from 'lucide-react'
import QRCode from 'qrcode'
import { useEffect, useMemo, useState } from 'react'
import type { LoginField, LoginStep } from '@/api/types'
import { td } from '@/lib/i18n'
import { ROBOT_FLOW } from '@/lib/robotCheck'
import { isPhone, isTouch } from '@/lib/screen'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { NetworkCalendar } from '../../calendar/NetworkCalendar'
import { hasSpaces } from '../../dialogs/SpacesDialog'
import { formatDuration } from '../../thread-parts/format'

export function Problem({ text, children }: { text: string; children?: React.ReactNode }) {
  return (
    <div className="problem" role="alert">
      <CircleAlert size={15} aria-hidden="true" />
      <span>{text}</span>
      {children}
    </div>
  )
}

/** Network texts come with markdown ticks and "Messages’s"; neither reads well on screen. */
export function tidy(text: string): string {
  return td(text.replace(/`/g, '').replace(/s’s\b/g, 's’'))
}

/** Discord gives one code per sign-in; the other networks replace it by themselves. */
const hasOneCode = (network: string): boolean => network === 'discord'

/** How many seconds a code stays valid. */
function lifetime(network: string, first: boolean): number {
  // Discord picks a time of about five minutes for each code. This stays below the shortest seen.
  if (network === 'discord') return 240
  if (network === 'whatsapp') return first ? 60 : 20
  return 30
}

export function QrImage({ data }: { data: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = QRCode.create(data, { errorCorrectionLevel: 'L' })
    let d = ''
    for (let y = 0; y < modules.size; y += 1) {
      for (let x = 0; x < modules.size; x += 1) {
        if (modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`
      }
    }
    return { size: modules.size, path: d }
  }, [data])
  return (
    <svg
      className="qr"
      viewBox={`-3 -3 ${size + 6} ${size + 6}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code to scan with your phone"
    >
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" />
      <path d={path} fill="#16181D" />
    </svg>
  )
}

/** A QR code that counts down to its end. Without a new code it offers to start over. */
function QrWithCountdown({
  data,
  network,
  onRestart,
}: {
  data: string
  network: string
  onRestart: () => void
}) {
  const [seen, setSeen] = useState({ data, count: 1 })
  if (seen.data !== data) setSeen({ data, count: seen.count + 1 })
  const ttl = lifetime(network, seen.count === 1)
  const [left, setLeft] = useState(ttl)

  useEffect(() => {
    const end = Date.now() + ttl * 1000
    setLeft(ttl)
    const timer = setInterval(() => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 250)
    return () => clearInterval(timer)
  }, [data, ttl])

  const stale = left === 0
  const single = hasOneCode(network)
  return (
    <div className="qr-box">
      <div className={`qr-frame${stale ? ' stale' : ''}`}>
        <QrImage data={data} />
        {stale && !single && (
          <div className="qr-over">
            <span className="spinner" />
            <span>Getting a new code…</span>
          </div>
        )}
      </div>
      <span className="qr-timer" aria-live="off">
        {stale
          ? 'The code ran out.'
          : single
            ? `This code works for ${formatDuration(left * 1000)}`
            : `New code in ${left} s`}
      </span>
      {stale && (
        <button type="button" className="btn" onClick={onRestart}>
          <RefreshCw size={14} /> Get a new code
        </button>
      )}
    </div>
  )
}

export function Display({
  step,
  network,
  name,
  onRestart,
}: {
  step: LoginStep
  network: string
  name: string
  onRestart: () => void
}) {
  const display = step.display
  if (!display || display.type === 'nothing') {
    return (
      <span className="waiting">
        <span className="spinner" role="status" aria-label="Waiting" /> Waiting for {name}…
      </span>
    )
  }
  if (display.type === 'qr' && (display.data || display.image_url)) {
    return (
      <>
        {display.data ? (
          <QrWithCountdown data={display.data} network={network} onRestart={onRestart} />
        ) : (
          <img className="qr" src={display.image_url} alt="QR code to scan with your phone" />
        )}
        <span className="waiting">
          <span className="status-dot syncing" /> Waiting for you to scan it with your phone
        </span>
        {isPhone() && isTouch() && (
          <p className="fine">
            Your phone cannot scan its own screen. Open Atrium on a computer or another device and
            add the account there.
          </p>
        )}
      </>
    )
  }
  if (display.type === 'emoji') {
    return (
      <>
        <output className="code emoji">{display.data}</output>
        <span className="waiting">
          <span className="status-dot syncing" /> Waiting for you to tap it on your phone
        </span>
      </>
    )
  }
  const code = display.data ?? ''
  // The code goes on a page in the browser, exactly as it is.
  if (step.help_url) {
    return (
      <>
        <output className="code">{code}</output>
        <a className="btn primary" href={step.help_url} target="_blank" rel="noreferrer">
          <ExternalLink size={15} /> Open the sign-in page
        </a>
        <span className="waiting">
          <span className="status-dot syncing" /> Waiting for you to finish in your browser
        </span>
      </>
    )
  }
  return (
    <>
      <output className="code">
        {code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code}
      </output>
      <span className="waiting">
        <span className="status-dot syncing" /> Waiting for you to type it on your phone
      </span>
    </>
  )
}

const INPUT_TYPES: Partial<Record<LoginField['type'], string>> = {
  password: 'password',
  token: 'password',
  phone_number: 'tel',
  email: 'email',
  url: 'url',
}

const AUTOCOMPLETE: Partial<Record<LoginField['type'], string>> = {
  phone_number: 'tel',
  email: 'email',
  '2fa_code': 'one-time-code',
}

const FALLBACK_HINT: Partial<Record<LoginField['type'], string>> = {
  phone_number: 'Include the country code, for example +31 6 12345678.',
  '2fa_code': 'Type the code exactly as you received it.',
}

function FieldInput({
  field,
  value,
  onChange,
  autoFocus,
}: {
  field: LoginField
  value: string
  onChange: (v: string) => void
  autoFocus: boolean
}) {
  const [shown, setShown] = useState(false)
  const secret = field.type === 'password' || field.type === 'token'
  if (field.type === 'select') {
    return (
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {field.options?.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    )
  }
  return (
    <span className="field-wrap">
      <input
        className={`input${field.type === '2fa_code' ? ' otp' : ''}`}
        type={secret && shown ? 'text' : (INPUT_TYPES[field.type] ?? 'text')}
        inputMode={field.type === '2fa_code' ? 'numeric' : undefined}
        autoComplete={AUTOCOMPLETE[field.type] ?? 'off'}
        autoFocus={autoFocus}
        spellCheck={false}
        placeholder={field.placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {secret && (
        <button
          type="button"
          className="icon-btn small"
          aria-label={shown ? 'Hide' : 'Show'}
          onClick={() => setShown((s) => !s)}
        >
          {shown ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      )}
    </span>
  )
}

export function Fields({
  step,
  busy,
  failed,
}: {
  step: LoginStep
  busy: boolean
  failed: boolean
}) {
  const fields = step.fields ?? []
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((f) => [
        f.id,
        f.default_value ?? (f.type === 'select' ? (f.options?.[0]?.value ?? '') : ''),
      ]),
    ),
  )
  const complete = fields.every((f) => f.optional || values[f.id]?.trim())
  const set = (id: string, value: string): void => setValues((v) => ({ ...v, [id]: value }))
  const first = fields.findIndex((f) => f.type !== 'select')

  return (
    <form
      className="fields"
      onSubmit={(e) => {
        e.preventDefault()
        if (complete && !busy) void useStore.getState().submitLogin({ fields: values })
      }}
    >
      {fields.map((f, i) => (
        <label key={f.id}>
          <span>
            {tidy(f.name)}
            {f.optional && <i> (optional)</i>}
          </span>
          <FieldInput
            field={f}
            value={values[f.id] ?? ''}
            onChange={(v) => set(f.id, v)}
            autoFocus={i === first}
          />
          {(f.description || FALLBACK_HINT[f.type]) && (
            <small>{tidy(f.description || FALLBACK_HINT[f.type] || '')}</small>
          )}
        </label>
      ))}
      {step.help_url && (
        <a className="help-link" href={step.help_url} target="_blank" rel="noreferrer">
          <ExternalLink size={13} /> Where do I find this?
        </a>
      )}
      <button className="btn primary" disabled={!complete || busy}>
        {busy ? 'Checking…' : failed ? 'Try again' : 'Continue'}
      </button>
    </form>
  )
}

export function CookieLogin({
  step,
  name,
  busy,
  failed,
}: {
  step: LoginStep
  name: string
  busy: boolean
  failed: boolean
}) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const spec = step.cookies
  const robot = useStore((s) => s.login.extra?.flowId === ROBOT_FLOW)

  const signIn = async (): Promise<void> => {
    if (!spec || !window.atrium) return
    setOpen(true)
    setError(null)
    try {
      const result = await window.atrium.openLoginWindow({
        url: spec.url,
        userAgent: spec.user_agent,
        waitForUrlPattern: spec.wait_for_url_pattern,
        extractJs: spec.extract_js,
        fields: spec.fields,
      })
      if (result.ok) await useStore.getState().submitLogin({ cookies: result.values })
      else if (!result.cancelled) setError(result.error ?? 'The sign-in did not finish.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The sign-in window could not open.')
    }
    setOpen(false)
  }

  if (!window.atrium?.openLoginWindow) {
    return (
      <Problem
        text={
          isWebVersion && robot
            ? 'This check opens in a window that only the desktop app has. Open Atrium on your computer and press Do the check there.'
            : isWebVersion
              ? 'This network signs in through a window that only the desktop app can open. In the app on your computer, go to Settings, Cloud and browser, choose the Cloud and connect the network there. It then shows up here as well.'
              : 'This way of signing in only works in the desktop app. Go back and pick another way, or open Atrium on your computer.'
        }
      />
    )
  }
  return (
    <>
      {error && <Problem text={error} />}
      <button className="btn primary wide" disabled={open || busy} onClick={() => void signIn()}>
        {open || busy ? (
          <span className="spinner" aria-hidden="true" />
        ) : (
          <ExternalLink size={16} aria-hidden="true" />
        )}
        {open
          ? 'Finish in the other window…'
          : busy
            ? 'Connecting…'
            : failed || error
              ? 'Try again'
              : robot
                ? 'Open the check'
                : `Sign in to ${name}`}
      </button>
      <ul className="assurances" hidden={robot}>
        <li>
          <Globe size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>You sign in on the page of {name} itself.</span>
        </li>
        <li>
          <LockKeyhole size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>Atrium never sees your password.</span>
        </li>
        <li>
          <AppWindow size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>The window is wiped when it closes.</span>
        </li>
      </ul>
    </>
  )
}

/** How Messenger is asked for the old messages of its encrypted chats. */
export const OLD_MESSAGES_FLOW = 'messenger-history-restore'

/** What came of doing something more for an account, such as getting old messages. The network says it, because it can also be nothing. */
export function Restored({ text }: { text?: string }) {
  return (
    <>
      <p>{text ? tidy(text) : 'Your old messages come in now. That can take a while.'}</p>
      <div className="connect-actions">
        <button
          className="btn primary"
          autoFocus
          onClick={() => void useStore.getState().finishLogin()}
        >
          Open inbox
        </button>
      </div>
    </>
  )
}

export function Done({ accountId, name }: { accountId?: string; name: string }) {
  const account = useStore((s) => (accountId ? s.accounts[accountId] : undefined))
  const { finishLogin, setView } = useStore.getState()
  return (
    <>
      <p>
        {account?.handle || account?.display_name
          ? `Signed in as ${account.handle || account.display_name}. `
          : ''}
        Your {name} chats are being loaded now. Recent ones show up in a moment, older messages keep
        arriving in the background.
      </p>
      {account && <NetworkCalendar accountId={account.id} />}
      <div className="connect-actions">
        <button className="btn primary" autoFocus onClick={() => void finishLogin()}>
          Open inbox
        </button>
        {account && hasSpaces(account.network) && (
          <button
            className="btn"
            onClick={() =>
              void finishLogin().then(() =>
                useStore.getState().openDialog({ type: 'spaces', accountId: account.id }),
              )
            }
          >
            Choose servers
          </button>
        )}
        <button
          className="btn"
          onClick={() => void finishLogin().then(() => setView('add-account'))}
        >
          Add another account
        </button>
      </div>
    </>
  )
}
