import { useState } from 'react'
import { formatFileSize } from '@/lib/time'
import { Group, Problem, Row, Switch, hasBridge } from './kit'

const MIN = 10

/** Electron puts "Error invoking remote method ..." in front of what the main process said. */
const reason = (e: unknown, fallback: string): string =>
  e instanceof Error
    ? e.message.replace(/^Error invoking remote method '[^']*': (Error: )?/, '')
    : fallback

export function BackupGroup() {
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [media, setMedia] = useState(true)
  const [open, setOpen] = useState('')
  const [busy, setBusy] = useState<'backup' | 'restore' | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [error, setError] = useState<{ at: 'backup' | 'restore'; text: string } | null>(null)
  if (!hasBridge('makeBackup') || !hasBridge('restoreBackup')) return null

  const backup = async (): Promise<void> => {
    setDone(null)
    if ([...password].length < MIN) {
      return setError({ at: 'backup', text: `Use at least ${MIN} characters.` })
    }
    if (password !== again) {
      return setError({ at: 'backup', text: 'The two passwords are not the same.' })
    }
    setBusy('backup')
    setError(null)
    try {
      const saved = await window.atrium!.makeBackup({ password, media })
      if (saved) {
        setDone(`Saved ${formatFileSize(saved.bytes)} to ${saved.path}`)
        setPassword('')
        setAgain('')
      }
    } catch (e) {
      setError({ at: 'backup', text: reason(e, 'The backup could not be made.') })
    }
    setBusy(null)
  }

  const restore = async (): Promise<void> => {
    setBusy('restore')
    setError(null)
    try {
      if (await window.atrium!.restoreBackup(open)) setOpen('')
    } catch (e) {
      setError({ at: 'restore', text: reason(e, 'This backup could not be read.') })
    }
    setBusy(null)
  }

  const field = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    onEnter: () => void,
    autoComplete: string,
  ): React.ReactNode => (
    <input
      className="input"
      type="password"
      aria-label={label}
      placeholder={label}
      autoComplete={autoComplete}
      value={value}
      disabled={busy !== null}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && onEnter()}
    />
  )

  return (
    <Group title="Backup" summary="Make or restore one" fold>
      <Row
        id="backup"
        title="Make a backup"
        hint="One encrypted file with your chats, accounts, labels and reminders. Nobody can open it without the password, and nobody can recover a password you forget."
        stacked
      >
        <div className="secret">
          {field(
            'Password for this backup',
            password,
            setPassword,
            () => undefined,
            'new-password',
          )}
          {field('The same password again', again, setAgain, () => void backup(), 'new-password')}
        </div>
        <button
          type="button"
          className="btn"
          disabled={busy !== null || !password || !again}
          onClick={() => void backup()}
        >
          {busy === 'backup' ? 'Making a backup…' : 'Choose where to save…'}
        </button>
        {error?.at === 'backup' && <Problem text={error.text} />}
        {done && (
          <span className="fine" role="status">
            {done}
          </span>
        )}
      </Row>
      <Switch
        title="Include photos, videos and files"
        hint="Off makes a much smaller file."
        checked={media}
        disabled={busy !== null}
        onChange={setMedia}
      />
      <Row
        id="restore"
        title="Restore a backup"
        hint="Replaces what is in Atrium now. Use a backup on one computer at a time: two computers with the same sign-ins disturb each other, and Signal and WhatsApp may ask you to link again."
        stacked
      >
        {field(
          'Password of the backup',
          open,
          setOpen,
          () => open && void restore(),
          'current-password',
        )}
        <button
          type="button"
          className="btn"
          disabled={busy !== null || !open}
          onClick={() => void restore()}
        >
          {busy === 'restore' ? 'Checking the backup…' : 'Choose the file…'}
        </button>
        {error?.at === 'restore' && <Problem text={error.text} />}
      </Row>
    </Group>
  )
}
