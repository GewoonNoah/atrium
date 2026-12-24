import { useState } from 'react'
import { getClient } from '@/api/session'
import type { HistoryImport } from '@/api/types'
import { NetworkBadge, useNetwork } from '@/components/NetworkBadge'
import { displayName } from '@/lib/files'
import { histories, isImporting } from '@/lib/history'
import { t } from '@/lib/i18n'
import { joinNames, networkInfo } from '@/lib/networks'
import { num } from '@/lib/stats'
import { useStore } from '@/store'

/** By itself a network only gives the newest messages of a chat. This gets the older ones. */
export function Imports({ list }: { list: HistoryImport[] }) {
  const networks = useStore((s) => s.networks)
  if (list.length === 0) return null
  const complete = list.filter((h) => h.state === 'done')
  return (
    <section className="import-card" aria-label="All your messages">
      <div>
        <h2>All your messages</h2>
        <p>
          By itself a network only gives the newest messages of a chat. Get the older ones here.
        </p>
      </div>
      {list.map((h) => h.state !== 'done' && <ImportRow key={h.network} history={h} />)}
      {complete.length > 0 && (
        <p className="import-complete">
          {t(
            'There is nothing more to get from {0}.',
            joinNames(complete.map((h) => networkInfo(networks, h.network).name)),
          )}
        </p>
      )}
    </section>
  )
}

function ImportRow({ history: h }: { history: HistoryImport }) {
  const { name } = useNetwork(h.network)
  const [busy, setBusy] = useState(false)
  const on = isImporting(h)
  // What is on this computer already: adding that touches nobody.
  const here = h.source === 'here' || h.waiting > 0
  // Then it is about messages: only the phone can tell whether a chat is complete.
  const adding = on && h.source === 'phone' && !h.ask_phone
  const set = (run: boolean, askPhone = false): void => {
    setBusy(true)
    getClient()
      .setHistoryImport(h.network, run, askPhone)
      .then((next) => useStore.setState({ history: histories(next) }))
      .catch(() => useStore.getState().showToast('Could not start the import', { tone: 'error' }))
      .finally(() => setBusy(false))
  }
  const ask = (): void =>
    useStore.getState().openDialog(
      h.source === 'phone'
        ? {
            type: 'confirm',
            title: 'Ask your phone for the rest?',
            text: 'WhatsApp shows “sync complete” on your phone for every 50 messages, so expect hundreds of notifications. Best done at night, with notifications of WhatsApp off. It can take hours, and you can pause it here.',
            action: 'Ask my phone',
            run: () => set(true, true),
          }
        : {
            type: 'confirm',
            title: t('Get all your messages from {0}?', name),
            text: t(
              'Atrium asks {0} for the older messages of your direct and group chats, a little at a time. That can take days, and you can pause it here. Large files come when you look at them. {0} did not make Atrium, and can limit or lock an account that asks for a lot.',
              name,
            ),
            action: 'Get them',
            run: () => set(true),
          },
    )
  const line = {
    idle: here
      ? 'There are older messages on this computer that are not in your chats yet. Adding them does not touch your phone.'
      : h.source === 'phone'
        ? 'What WhatsApp gave this computer is in your chats. Your phone may have more, from before that.'
        : t('{0} may have older messages than the ones in your chats.', name),
    running: h.ask_phone
      ? 'Leave Atrium open and your phone on the internet. This can take hours.'
      : h.source === 'network'
        ? 'A little at a time. This can take days, and goes on when you open Atrium again.'
        : 'Adding what is on this computer. This takes a few minutes.',
    phone:
      h.source === 'phone'
        ? 'Your phone does not answer. Open WhatsApp on it; Atrium tries again by itself.'
        : t('{0} does not answer. Atrium tries again by itself.', name),
    offline: t('{0} is not connected. Atrium goes on when it is.', name),
    full: 'Your disk is almost full. Free some space; Atrium then goes on by itself.',
    done: '',
  }[h.state]
  return (
    <div className="import-row">
      <div className="import-head">
        <NetworkBadge id={h.network} size={24} />
        <div>
          <h3>{name}</h3>
          <p>{line}</p>
        </div>
        {on ? (
          <button type="button" className="btn" disabled={busy} onClick={() => set(false)}>
            Pause
          </button>
        ) : here ? (
          <button type="button" className="btn primary" disabled={busy} onClick={() => set(true)}>
            Add them
          </button>
        ) : (
          <button type="button" className="btn" disabled={busy} onClick={ask}>
            {h.source === 'phone' ? 'Ask my phone…' : 'Get them…'}
          </button>
        )}
      </div>
      {on && (
        <progress
          max={adding ? h.messages + h.waiting : h.chats}
          value={adding ? h.messages : h.done}
          aria-label={adding ? 'Messages that are in your chats' : 'Chats that are complete'}
        />
      )}
      <p className="import-state" role="status">
        {!adding && <span>{t('{0} of {1} chats complete', num(h.done), num(h.chats))}</span>}
        <span>{t('{0} messages here', num(h.messages))}</span>
        {adding && h.waiting > 0 && (
          <span>
            {h.waiting === 1 ? '1 message to go' : t('{0} messages to go', num(h.waiting))}
          </span>
        )}
        {on && h.chat && <span className="truncate">{displayName(h.chat)}</span>}
      </p>
    </div>
  )
}
