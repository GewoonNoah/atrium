import { Pencil, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Mailbox, MailIndex } from '@/api/mail'
import { getClient } from '@/api/session'
import { td } from '@/lib/i18n'
import { waitsFor } from '@/lib/mail'
import { CHECK_MINUTES } from '@/lib/mailPrefs'
import { useHome } from '@/lib/home'
import { askForMailLinks, canTakeMailLinks } from '@/lib/mailLinks'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { Group, Problem, Row, Segmented, Switch } from '../settings-parts/kit'
import { AskForMail } from './AskForMail'
import { BoxMark, boxProblem, boxStatus } from './BoxMark'
import { confirmRemoveMailbox } from './EditMailbox'
import { signInAtBox } from './signIn'

const AWAKE = [0, 1, 2, 3, 5, 10].map((v) => ({
  value: v,
  label: v === 0 ? 'Automatic' : String(v),
}))
const CHECK = CHECK_MINUTES.map((v) => ({ value: v, label: v === 0 ? 'Never' : `${v} min` }))

export function MailSettings() {
  const boxes = useStore((s) => s.mail.boxes)
  const { openDialog } = useStore.getState()
  const at = useHome((s) => s.mail)
  const ask = useHome((s) => s.ask)
  // Adding and removing mailboxes, and how their pages work, belong to the computer.
  if (isWebVersion)
    return (
      <Group title="Mailboxes">
        {at === 'here' && boxes.map((b) => <MailboxRow key={b.id} box={b} />)}
        <Row
          id="add-mailbox"
          title={at === 'off' ? 'Mail in the browser is off' : 'Mailboxes are on your computer'}
          hint={
            at === 'off'
              ? ask === 'waiting'
                ? 'Atrium on your computer now asks whether mail may be in the browser.'
                : 'Turn it on in Atrium on your computer: Settings, Cloud and browser.'
              : 'You add and remove them in Atrium on your computer.'
          }
        >
          {at === 'off' && ask === 'none' && <AskForMail />}
        </Row>
      </Group>
    )
  return (
    <Group title="Mailboxes">
      {boxes.length === 0 && (
        <div className="srow stacked">
          <div className="srow-text">
            <b>No mailboxes yet</b>
            <span>Read and write your mail next to your chats: Outlook, Gmail or any other.</span>
          </div>
        </div>
      )}
      {boxes.map((b) => (
        <MailboxRow key={b.id} box={b} />
      ))}
      <div className="srow srow-foot">
        <button
          className="btn"
          type="button"
          id="s-add-mailbox"
          onClick={() => openDialog({ type: 'mail-add' })}
        >
          <Plus size={15} aria-hidden="true" /> Add mailbox
        </button>
      </div>
    </Group>
  )
}

/** How mail shows and is found, for all mailboxes together. */
export function MailOptions() {
  const boxes = useStore((s) => s.mail.boxes)
  const settings = useStore((s) => s.mail.webSettings)
  const here = useHome((s) => s.mail) === 'here' || !isWebVersion
  const web = !isWebVersion && boxes.some((b) => b.kind === 'web')
  const imap = boxes.some((b) => b.kind === 'imap')
  const { setMailWeb } = useStore.getState()
  if (!here || boxes.length === 0) return null
  return (
    <Group title="Mail options" summary="Pictures, logos and search" fold>
      <AmongChats />
      <Pictures />
      <Logos />
      {imap && !isWebVersion && (
        <>
          <SearchAll />
          <MailLinks />
        </>
      )}
      {imap && isWebVersion && canTakeMailLinks() && <WebMailLinks />}
      {web && (
        <>
          <Row
            id="mail-awake"
            title="Web mailboxes that stay awake"
            brief
            hint="These open at once. Every page takes a few hundred MB of memory; the others load again when you open them. Automatic looks at how much memory this computer has, and how much of it is free."
          >
            <Segmented
              label="Web mailboxes that stay awake"
              value={settings.awake}
              options={
                AWAKE.some((o) => o.value === settings.awake)
                  ? AWAKE
                  : [...AWAKE, { value: settings.awake, label: String(settings.awake) }]
              }
              onChange={(awake) => setMailWeb({ awake })}
            />
          </Row>
          <Row
            id="mail-check"
            title="Look for new mail in the others"
            hint="Atrium opens a sleeping page for a moment to see how much is unread."
          >
            <Segmented
              label="Look for new mail in the others"
              value={settings.checkMinutes}
              options={CHECK}
              onChange={(checkMinutes) => setMailWeb({ checkMinutes })}
            />
          </Row>
        </>
      )}
    </Group>
  )
}

function AmongChats() {
  const on = useStore((s) => s.prefs.mailInInbox)
  return (
    <Switch
      id="mail-in-inbox"
      title="Mail among your chats"
      brief
      hint="Shows the mail of all inboxes in All chats and Unread, in one list by date. The mail screen stays as it is."
      checked={on}
      onChange={(v) => useStore.getState().setPref('mailInInbox', v)}
    />
  )
}

function Pictures() {
  const on = useStore((s) => s.prefs.mailImages)
  return (
    <Switch
      id="mail-images"
      title="Load pictures in mail"
      hint="Pictures from the internet show when you open a mail. They tell the sender that you opened it. In junk they always wait for a click."
      checked={on}
      onChange={(v) => useStore.getState().setPref('mailImages', v)}
    />
  )
}

function Logos() {
  const on = useStore((s) => s.prefs.mailLogos)
  return (
    <Switch
      id="mail-logos"
      title="Logos of senders"
      hint="Atrium gets the icon of an organisation from its own website and keeps it here. That site sees your IP address, but not your address or that you got mail. Not for junk."
      checked={on}
      onChange={(v) => useStore.getState().setPref('mailLogos', v)}
    />
  )
}

const INDEX_LOOK_MS = 3000

/** Whether the text of all mail comes to this computer, and how far that is. */
function SearchAll() {
  const [index, setIndex] = useState<MailIndex | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    const look = (): void => {
      getClient()
        .mail.index()
        .then((now) => {
          if (!gone) setIndex(now)
        })
        .catch(() => undefined)
    }
    look()
    const timer = setInterval(look, INDEX_LOOK_MS)
    return () => {
      gone = true
      clearInterval(timer)
    }
  }, [])
  if (!index) return null
  const busy = index.enabled ? index.mailboxes.filter((m) => !m.done) : []
  const ready = busy.reduce((n, m) => n + m.ready, 0)
  const total = busy.reduce((n, m) => n + m.total, 0)
  return (
    <>
      <Switch
        id="mail-index"
        title="Search all mail on this computer"
        brief
        hint="Atrium keeps the text of all your mail here, also of the archive and other folders, so that a search is instant and works offline. Files stay on the server. Of Outlook on the web it keeps the sender, subject and first words."
        checked={index.enabled}
        onChange={(enabled) => {
          setError(null)
          getClient()
            .mail.setIndex(enabled)
            .then(setIndex)
            .catch((e: unknown) => setError(errorMessage(e, 'This could not be changed')))
        }}
      />
      {busy.length > 0 && (
        <div className="srow">
          <div className="srow-text">
            <span role="status">{`Getting your mail ready to search: ${ready} of ${total}`}</span>
          </div>
        </div>
      )}
      {error && <Problem text={error} />}
    </>
  )
}

/** Whether a click on an address in another program opens a mail here. The system decides. */
function MailLinks() {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    window.atrium
      ?.mailtoDefault?.(false)
      .then(setOn)
      .catch(() => undefined)
  }, [])
  if (on === null) return null
  const choose = async (): Promise<void> => {
    const accepted = (await window.atrium?.mailtoDefault?.(true).catch(() => false)) ?? false
    setOn(accepted)
    setError(
      accepted
        ? null
        : 'Your computer did not accept this. Choose Atrium in its settings for default apps.',
    )
  }
  return (
    <Row
      id="mail-links"
      title="Open mail links in Atrium"
      hint="When you click an email address in another program, a new mail opens here."
    >
      {on ? (
        <span className="mail-links-on">Atrium opens them</span>
      ) : (
        <button type="button" className="btn" onClick={() => void choose()}>
          Use Atrium
        </button>
      )}
      {error && <Problem text={error} />}
    </Row>
  )
}

/** The same in a browser, which asks the person itself. */
function WebMailLinks() {
  const [asked, setAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ask = (): void => {
    try {
      askForMailLinks()
      setAsked(true)
      setError(null)
    } catch {
      setError('Your browser did not accept this.')
    }
  }
  return (
    <Row
      id="mail-links"
      title="Open mail links in Atrium"
      hint={
        asked
          ? 'Your browser asks whether Atrium may do this. No question? Then you answered it before: look in the settings of your browser.'
          : 'When you click an email address on a web page, a new mail opens here.'
      }
    >
      <button type="button" className="btn" onClick={ask}>
        Use Atrium
      </button>
      {error && <Problem text={error} />}
    </Row>
  )
}

function MailboxRow({ box }: { box: Mailbox }) {
  const web = useStore((s) => s.mail.web[box.id])
  const [error, setError] = useState<string | null>(null)
  const problem = boxProblem(box, web)
  const first = useStore((s) => waitsFor(box.id, s.mail.boxes))
  const { openDialog, openMailboxPage } = useStore.getState()
  return (
    <div className="srow account">
      <BoxMark box={box} size={36} />
      <div className="srow-text">
        <b className="truncate">
          <bdi>{box.name}</bdi>
        </b>
        <span className="truncate">
          <span className={`status-dot${problem ? ' warn' : ' ok'}`} />{' '}
          {first ? `Opens with the sign-in of ${first.name}` : boxStatus(box, web)}
          {box.email !== box.name && ` · ${box.email}`}
        </span>
        {problem && !first && box.error && <span>{td(box.error)}</span>}
        {box.secret_in === 'file' && (
          <span>No keychain on this computer: the password is in a file only you can read.</span>
        )}
        {error && <Problem text={error} />}
      </div>
      <div className="srow-actions">
        {box.state === 'needs_password' ? (
          !isWebVersion &&
          !first && (
            <button type="button" className="btn" onClick={() => signInAtBox(box)}>
              {box.provider === 'microsoft' ? 'Sign in' : 'New password'}
            </button>
          )
        ) : box.state === 'offline' ? (
          <button
            type="button"
            className="btn"
            onClick={() => {
              setError(null)
              getClient()
                .mail.reconnect(box.id)
                .catch((e: unknown) => setError(errorMessage(e)))
            }}
          >
            Reconnect
          </button>
        ) : (
          problem && (
            <button type="button" className="btn" onClick={() => openMailboxPage(box.id)}>
              Open
            </button>
          )
        )}
        <button
          type="button"
          className="icon-btn"
          aria-label={`Edit ${box.name}`}
          title="Edit"
          onClick={() => openDialog({ type: 'mail-edit', id: box.id })}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
        {!isWebVersion && (
          <button type="button" className="btn quiet" onClick={() => confirmRemoveMailbox(box)}>
            Remove
          </button>
        )}
      </div>
    </div>
  )
}
