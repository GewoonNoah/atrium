import { useMemo } from 'react'
import { useAllConversations } from '@/hooks/useConversations'
import { useStore } from '@/store'
import { privateByDefault } from '@/lib/prefs'
import { joinNames, networkInfo } from '@/lib/networks'
import { Group, Row, Switch } from './kit'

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
