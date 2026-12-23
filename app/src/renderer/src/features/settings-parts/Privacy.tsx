import { useEffect, useMemo, useState } from 'react'
import { getClient } from '@/api/session'
import { useAllConversations } from '@/hooks/useConversations'
import { useStore } from '@/store'
import { privateByDefault } from '@/lib/prefs'
import { joinNames, networkInfo } from '@/lib/networks'
import { Group, Problem, Row, Switch } from './kit'

/** Names of the networks where no chat has the feature, so the setting changes nothing there. */
function useMissing(feature: 'read_receipts' | 'typing'): string {
  const chats = useStore((s) => s.chats)
  const networks = useStore((s) => s.networks)
  return useMemo(() => {
    const seen = new Map<string, boolean>()
    for (const c of Object.values(chats)) {
      seen.set(c.network, (seen.get(c.network) ?? false) || c.capabilities[feature])
    }
    const names = [...seen].filter(([, has]) => !has).map(([id]) => networkInfo(networks, id).name)
    return joinNames(names)
  }, [chats, networks, feature])
}

/** The core keeps this setting, because messages also disappear while no window is open. */
function KeepVanishing() {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    getClient()
      .keeping()
      .then((k) => live && setOn(k.vanishing))
      .catch(() => live && setError('Could not read this setting.'))
    return () => {
      live = false
    }
  }, [])

  const change = (vanishing: boolean): void => {
    setOn(vanishing)
    setError(null)
    getClient()
      .setKeeping({ vanishing })
      .catch(() => {
        setOn(!vanishing)
        setError('Could not change this setting. Try again.')
      })
  }

  return (
    <>
      <Switch
        id="keep-vanishing"
        title="Keep view-once and disappearing messages"
        hint="You can still open them after they are gone from the chat. Atrium encrypts them. The sender does not expect this. View-once photos and videos only work on Signal, Telegram and Instagram: on other networks Atrium does not get them."
        checked={on ?? false}
        disabled={on === null}
        onChange={change}
      />
      {error && (
        <div className="srow">
          <Problem text={error} />
        </div>
      )}
    </>
  )
}

export function PrivacySettings() {
  const prefs = useStore((s) => s.prefs)
  const conversations = useAllConversations()
  const { setPref, setChatPref, setPrivateByDefault } = useStore.getState()
  const noReceipts = useMissing('read_receipts')
  const noTyping = useMissing('typing')
  const own = Object.entries(prefs.chats).filter(([, c]) => c.incognito !== undefined)

  return (
    <>
      <Group title="When you read">
        <Switch
          id="read-privately"
          title="Read privately by default"
          hint="Others do not see that you read or type, in every chat, also new ones. You can still choose differently for one chat. Sending a message still shows you are here."
          checked={privateByDefault(prefs)}
          onChange={setPrivateByDefault}
        />
        <Switch
          id="hide-receipts"
          title="Hide read receipts"
          hint={
            <>
              Read messages without telling the sender. WhatsApp, Messenger and X then do not show
              you when others are typing.
              {noReceipts && ` Nothing changes on ${noReceipts}, which has no read receipts.`}
            </>
          }
          checked={prefs.hideReceipts}
          onChange={(v) => setPref('hideReceipts', v)}
        />
        <Switch
          id="hide-typing"
          title="Hide that I am typing"
          hint={
            <>
              Others do not see the “typing…” signal while you write. WhatsApp, Messenger and X then
              do not show you when others are typing.
              {noTyping && ` Nothing changes on ${noTyping}, which has no typing signal.`}
            </>
          }
          checked={prefs.hideTyping}
          onChange={(v) => setPref('hideTyping', v)}
        />
        <Switch
          id="hide-deleted"
          title="Hide deleted messages"
          hint="Messages that someone deletes disappear from your view instead of leaving a note."
          checked={prefs.hideDeleted}
          onChange={(v) => setPref('hideDeleted', v)}
        />
        <KeepVanishing />
      </Group>
      {own.length > 0 && (
        <Group title="Different for some chats">
          {own.map(([key, c]) => {
            const name = conversations.find((x) => x.key === key)?.title ?? 'A chat'
            return (
              <Row
                key={key}
                title={name}
                hint={c.incognito ? 'Always read privately' : 'Always shows that you read and type'}
              >
                <button
                  type="button"
                  className="btn"
                  onClick={() => setChatPref(key, { incognito: undefined })}
                >
                  Use the general setting
                </button>
              </Row>
            )
          })}
        </Group>
      )}
    </>
  )
}
