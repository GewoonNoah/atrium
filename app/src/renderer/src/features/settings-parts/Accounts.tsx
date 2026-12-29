import { Pencil, Plus } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import type { Account } from '@/api/types'
import { getClient } from '@/api/session'
import { Avatar } from '@/components/Avatar'
import { useNetwork } from '@/components/NetworkBadge'
import { useNow } from '@/hooks/useNow'
import { td } from '@/lib/i18n'
import { accountLevel, accountStatusText } from '@/lib/health'
import { movedTo } from '@/lib/moved'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { hasSpaces } from '../dialogs/SpacesDialog'
import { hasWorkStatus } from '../dialogs/WorkStatusDialog'
import { CalendarSettings } from '../calendar/CalendarSettings'
import { MailOptions, MailSettings } from '../mail/MailSettings'
import { asideText, showPlace, useElsewhere } from '../sync/elsewhere'
import { OLD_MESSAGES_FLOW } from './connect/Steps'
import { Group, Problem, Switch } from './kit'

export function AccountsSettings() {
  const accounts = useStore((s) => s.accounts)
  const hosted = useStore((s) => s.health?.always_on)
  const mirror = useStore((s) => s.prefs.mirror)
  const list = useMemo(
    () => Object.values(accounts).sort((a, b) => a.network.localeCompare(b.network)),
    [accounts],
  )
  return (
    <>
      <Group>
        {list.length === 0 ? (
          <div className="srow stacked">
            <div className="srow-text">
              <b>No accounts yet</b>
              <span>
                {hosted
                  ? 'Connect WhatsApp, Telegram and more. Your chats are kept in the Cloud.'
                  : 'Connect WhatsApp, Telegram and more. Your chats stay on this computer.'}
              </span>
            </div>
          </div>
        ) : (
          list.map((a) => <AccountRow key={a.id} account={a} />)
        )}
        <div className="srow srow-foot">
          <button
            className="btn"
            type="button"
            id="s-add-account"
            onClick={() => useStore.getState().setView('add-account')}
          >
            <Plus size={15} aria-hidden="true" /> Add account
          </button>
          {!isWebVersion && (
            <button
              className="btn quiet"
              type="button"
              id="s-move-accounts"
              onClick={() => useStore.getState().setView('move-accounts')}
            >
              Bring accounts over from another app
            </button>
          )}
        </div>
      </Group>
      <MailSettings />
      <CalendarSettings />
      <MailOptions />
      <Group title="On the network itself" summary="Pin, mute and unread" fold>
        <Switch
          id="mirror"
          title="Repeat pin, mute and unread on the network"
          hint="What you pin, mute or mark as unread here also changes in the network’s own app, where it can. Archiving stays in Atrium."
          checked={mirror}
          onChange={(v) => useStore.getState().setPref('mirror', v)}
        />
      </Group>
    </>
  )
}

function AccountRow({ account }: { account: Account }) {
  const elsewhere = useElsewhere(account)
  const { name } = useNetwork(account.network)
  const now = useNow()
  const hosted = useStore((s) => s.health?.always_on) && !account.aside
  const chatCount = useStore((s) => {
    let n = 0
    for (const c of Object.values(s.chats)) if (c.account_id === account.id) n += 1
    return n
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const level = accountLevel(account)
  const place = movedTo(account)
  const signedOut = account.state === 'bad_credentials' || account.state === 'logged_out'
  const title = account.custom_name || account.display_name || account.handle || name
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState('')

  const saveName = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const next = await getClient().renameAccount(account.id, draft.trim())
      useStore.setState((s) => ({ accounts: { ...s.accounts, [next.id]: next } }))
      setRenaming(false)
    } catch (e) {
      setError(errorMessage(e, 'Could not save the name. Try again.'))
    }
    setBusy(false)
  }

  const reconnect = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await useStore.getState().reconnectAccount(account.id)
    } catch (e) {
      setError(errorMessage(e, 'Could not reconnect. Try again.'))
    }
    setBusy(false)
  }

  const oldMessages = (): void => {
    const state = useStore.getState()
    state.setView('add-account')
    void state.startLogin(account.network, OLD_MESSAGES_FLOW, account.id)
  }

  return (
    <div className="srow account">
      <Avatar
        name={title}
        seed={account.id}
        url={account.avatar_url}
        size={40}
        networks={[account.network]}
      />
      <div className="srow-text">
        {renaming ? (
          <form className="account-rename" onSubmit={(e) => void saveName(e)}>
            <input
              className="input"
              autoFocus
              value={draft}
              maxLength={40}
              placeholder={account.display_name || name}
              aria-label="Account name"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)}
            />
            <button type="submit" className="btn primary" disabled={busy}>
              Save
            </button>
            <button type="button" className="btn" onClick={() => setRenaming(false)}>
              Cancel
            </button>
          </form>
        ) : (
          <b className="truncate">
            <bdi>{title}</bdi>
          </b>
        )}
        <span className="truncate">
          {level === 'ok' && (
            <>
              <span className="status-dot ok" /> {accountStatusText(account, name, now)} ·{' '}
            </>
          )}
          {name}
          {account.custom_name && account.display_name ? ` · ${account.display_name}` : ''}
          {account.handle && account.handle !== title ? ` · ${account.handle}` : ''}
          {account.aside && (
            <>
              {' · '}
              <span>{asideText()}</span>
            </>
          )}
          {chatCount > 0 ? ` · ${chatCount} ${chatCount === 1 ? 'chat' : 'chats'}` : ''}
        </span>
        {level !== 'ok' && (
          <span>
            <span className={`status-dot ${level}`} /> {accountStatusText(account, name, now)}
          </span>
        )}
        {level === 'warn' && account.state_message && <span>{td(account.state_message)}</span>}
        {error && <Problem text={error} />}
      </div>
      <div className="srow-actions">
        <button
          type="button"
          className="icon-btn"
          aria-label="Rename account"
          title="Rename"
          onClick={() => {
            setDraft(account.custom_name ?? '')
            setRenaming(true)
          }}
        >
          <Pencil size={14} aria-hidden="true" />
        </button>
        {hasSpaces(account.network) && level === 'ok' && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              useStore.getState().openDialog({ type: 'spaces', accountId: account.id })
            }
          >
            Servers
          </button>
        )}
        {hasWorkStatus(account.network) && level === 'ok' && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              useStore.getState().openDialog({ type: 'work-status', accountId: account.id })
            }
          >
            Status
          </button>
        )}
        {account.network === 'messenger' && level === 'ok' && !elsewhere && (
          <button type="button" className="btn" onClick={oldMessages}>
            Old encrypted messages
          </button>
        )}
        {place && (
          <button type="button" className="btn" onClick={() => void showPlace(place)}>
            Show these chats
          </button>
        )}
        {/* Also after a move: the other Atrium may be gone. Not from elsewhere, where it cannot be done. */}
        {level === 'warn' &&
          !(elsewhere && (place || account.aside)) &&
          (signedOut ? (
            <button
              type="button"
              className="btn"
              onClick={() => useStore.getState().signIn(account.network, account.aside)}
            >
              Sign in again
            </button>
          ) : (
            <button type="button" className="btn" disabled={busy} onClick={() => void reconnect()}>
              {busy ? 'Connecting…' : 'Reconnect'}
            </button>
          ))}
        {!elsewhere && (
          <button
            type="button"
            className="btn quiet"
            onClick={() =>
              useStore.getState().openDialog({
                type: 'confirm',
                title: `Remove this ${name} account?`,
                text: hosted
                  ? `The Cloud signs out and deletes this account’s chats, so they are gone on all your computers and in the browser. Your messages stay on ${name} itself.`
                  : `Atrium signs out and deletes this account’s chats from this computer. Your messages stay on ${name} itself.`,
                action: 'Remove account',
                danger: true,
                run: async () => {
                  await useStore.getState().removeAccount(account.id)
                  useStore.getState().showToast(`Removed ${title}`, { tone: 'done' })
                },
              })
            }
          >
            Remove
          </button>
        )}
      </div>
    </div>
  )
}
