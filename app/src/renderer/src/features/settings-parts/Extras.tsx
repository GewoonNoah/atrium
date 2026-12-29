import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SecretName } from '@shared/ipc'
import { askAi, bridgeError } from '@/lib/ai'
import { isOwnService, lookInCloud, moveToCloud, saveInCloud, useCloudKeys } from '@/lib/cloudKeys'
import { ownHelper } from '@/lib/aiProvider'
import { useHasAi } from '@/lib/helper'
import { td } from '@/lib/i18n'
import { useVoiceText } from '@/lib/voiceText'
import { useStore } from '@/store'
import { isWebVersion } from '@/lib/web'
import { useAnswers } from '../mail/ready'
import { AgentSettings } from './Agents'
import { ClaudeCode, LocalModel, checkUrl } from './AiProviders'
import { Group, Problem, Row, Segmented, Switch, TextSetting, hasBridge } from './kit'
import { SpeechModelRow } from './SpeechModel'

/** Keys are saved on the computer, or in the cloud with the chats. A browser only has the last. */
export function useCanSaveKeys(): boolean {
  const cloud = useCloudKeys((s) => s.where === 'cloud')
  useEffect(() => void lookInCloud(true), [])
  return cloud || (hasBridge('hasSecret') && hasBridge('setSecret'))
}

export function SecretRow({
  id,
  name,
  title,
  hint,
  address,
  without,
  children,
}: {
  id: string
  name: SecretName
  title: string
  hint: string
  /** The service that the key is for. */
  address?: string
  /** What to say when there is no key. */
  without?: string
  children?: React.ReactNode
}) {
  const { where, keys } = useCloudKeys()
  // The cloud cannot reach a service on this computer, so the key for that stays here.
  const own = address !== undefined && isOwnService(address)
  const cloud = where === 'cloud' && !own
  const unsure = !own && (where === 'looking' || where === 'away')
  const [here, setHere] = useState<boolean | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saved = unsure ? null : cloud ? !!keys?.[name] : here

  useEffect(() => {
    void window.atrium
      ?.hasSecret(name)
      .then(setHere)
      .catch(() => setHere(false))
  }, [name])

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await action()
      setValue('')
    } catch (e) {
      setError(bridgeError(e, 'Could not store the key. Try again.'))
    }
    setBusy(false)
  }

  const store = (next: string): Promise<void> =>
    run(async () => {
      if (cloud) await saveInCloud(name, { value: next, url: address })
      // A key that is in the cloud does not stay here as well.
      if (!cloud || next) await window.atrium?.setSecret(name, cloud ? '' : next, address)
      setHere(cloud ? (next ? false : here) : next !== '')
    })

  const share = (): Promise<void> =>
    run(async () => {
      await moveToCloud(name, address)
      setHere(false)
    })

  return (
    <Row id={id} title={title} hint={hint} stacked>
      <form
        className="secret"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void store(value.trim())
        }}
      >
        <input
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${title} key`}
          placeholder={saved ? 'Paste a new key to replace it' : 'Paste your key'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="submit" className="btn" disabled={busy || unsure || !value.trim()}>
          Save key
        </button>
        {saved && (
          <button type="button" className="btn" disabled={busy} onClick={() => void store('')}>
            Remove
          </button>
        )}
        {cloud && !saved && here && (
          <button type="button" className="btn" disabled={busy} onClick={() => void share()}>
            Use on all devices
          </button>
        )}
      </form>
      <span className="secret-state">
        {saved ? (
          <>
            <Check size={14} aria-hidden="true" />{' '}
            {cloud ? 'Key saved in the cloud, for all your devices' : 'Key saved on this computer'}
          </>
        ) : saved === false ? (
          cloud && here ? (
            'This key is only on this computer.'
          ) : (
            (without ?? 'No key saved. This stays off until you add one.')
          )
        ) : (
          ' '
        )}
      </span>
      {where === 'old' && !own && (
        <span className="secret-state">
          Atrium in the cloud has an older version, so this key stays on this computer.
        </span>
      )}
      {where === 'away' && !own && (
        <Problem text="Atrium in the cloud cannot be reached right now. Try again in a moment." />
      )}
      {error && <Problem text={error} />}
      {children}
    </Row>
  )
}

/** Speech as text, made on this computer. */
function VoiceTextGroup() {
  const model = useVoiceText((s) => s.model)
  const on = useStore((s) => s.prefs.voiceText)
  if (!hasBridge('downloadSpeech')) return null
  return (
    <Group
      title="Speech as text"
      hint="One model for hands-free, voice messages and sound files such as mp3. Read a voice message instead of playing it, and find it in search. It happens on this computer: the recording goes nowhere."
    >
      <SpeechModelRow
        id="speech-model"
        title="Speech model"
        hint={
          model.status === 'ready'
            ? 'On this computer. It uses about 2 GB of memory while it works, and gives it back a minute later.'
            : 'A download of 660 MB, once. It knows 25 European languages, such as Dutch and English, and hears which one is spoken.'
        }
      />
      <Switch
        id="voice-text"
        title="Turn new voice messages into text"
        hint="As soon as they come in. For older ones, press the button next to the recording."
        checked={on}
        disabled={model.status !== 'ready'}
        onChange={(v) => useStore.getState().setPref('voiceText', v)}
      />
    </Group>
  )
}

/** Off until chosen: it is the one AI helper that works without a click for each mail. */
function AnswersAhead() {
  const mail = useStore((s) => s.mail.boxes.some((b) => b.kind === 'imap'))
  const { ahead, setAhead } = useAnswers()
  if (!mail) return null
  return (
    <Switch
      id="answers-ahead"
      title="Prepare answers to new mail"
      hint="When a person writes you, that mail, its conversation and up to three mails you sent them before go to your AI service by themselves. The answer waits under Answers ready in Mail until you read and send it. Newsletters and automatic mail stay out, and it stops at 40 mails a day."
      checked={ahead}
      onChange={setAhead}
    />
  )
}

/** One small question, to see that it works. */
function CheckConnection() {
  const [test, setTest] = useState<{ busy: boolean; ok: boolean; text: string | null }>({
    busy: false,
    ok: false,
    text: null,
  })
  const check = async (): Promise<void> => {
    setTest({ busy: true, ok: false, text: null })
    try {
      await askAi('Reply with the single word OK.', 'Ping')
      setTest({ busy: false, ok: true, text: 'The service answered.' })
    } catch (e) {
      setTest({
        busy: false,
        ok: false,
        text: e instanceof Error ? e.message : 'The service did not answer.',
      })
    }
  }
  return (
    <div className="secret">
      <button type="button" className="btn" disabled={test.busy} onClick={() => void check()}>
        {test.busy ? 'Checking…' : 'Check the connection'}
      </button>
      {test.text &&
        (test.ok ? (
          <span className="secret-state">{test.text}</span>
        ) : (
          <Problem text={test.text} />
        ))}
    </div>
  )
}

/** Off until chosen: it asks while you write, without a click. */
function CompleteMessages({ ready }: { ready: boolean }) {
  const on = useStore((s) => s.prefs.completeMessages)
  return (
    <Switch
      id="complete-messages"
      title="Suggest the rest of your message"
      hint="In a chat you see in grey how your message could go on, or an answer when you have not typed yet. Tab puts it in the field, Esc hides it, and only you send. For this, the last 30 messages of the chat and what you typed go to the AI you use, without a click."
      checked={on}
      disabled={!ready && !on}
      onChange={(v) => useStore.getState().setPref('completeMessages', v)}
    />
  )
}

export function ExtrasSettings() {
  const prefs = useStore((s) => s.prefs)
  // An agent would be connected to a folder that is gone afterwards.
  const sample = useStore((s) => s.sample)
  const { setPref } = useStore.getState()
  const ai = useHasAi()
  const secrets = useCanSaveKeys()
  const cloud = useCloudKeys((s) => (s.where === 'cloud' ? s.keys : null))
  // An address that was typed and waits for its key.
  const [typed, setTyped] = useState<string | null>(null)
  const [moved, setMoved] = useState<string | null>(null)
  const own = isOwnService(prefs.aiUrl)
  const address = typed ?? (cloud?.ai && !own ? cloud.ai_url : prefs.aiUrl)
  useEffect(() => {
    setTyped(null)
    setMoved(null)
  }, [cloud?.ai_url])
  const setAddress = (url: string): void => {
    setPref('aiUrl', url)
    setMoved(null)
    if (!cloud?.ai || isOwnService(url)) return setTyped(null)
    setTyped(url)
    // The cloud keeps the key for the service it was saved for, and says so with another address.
    saveInCloud('ai', { url }).catch((e: unknown) =>
      setMoved(e instanceof Error ? td(e.message) : 'Could not save this.'),
    )
  }
  const choice = hasBridge('aiClaude')
  const helper = choice ? ownHelper() : null

  const key = (
    <SecretRow
      id="ai-key"
      name="ai"
      title="AI key"
      hint={
        cloud && !own
          ? 'Kept in the cloud with your chats, for the service address you chose. Your questions go to the service from there. If you change the address, save the key again. It is never shown again.'
          : 'Stored encrypted by your operating system and kept for the service address you chose. If you change the address, save the key again. It is never shown again.'
      }
      address={address}
      without={
        !isWebVersion
          ? undefined
          : ai
            ? 'No key needed while your computer is on with Atrium open: it does this, with the AI that you chose there.'
            : 'No key saved. Add one, or choose the AI on your computer, such as Claude Code, and keep Atrium open there.'
      }
    >
      {!helper && <CheckConnection />}
    </SecretRow>
  )
  const service = (
    <>
      <TextSetting
        id="ai-url"
        title="Service address"
        hint="Any service that works like the OpenAI API."
        value={address}
        validate={checkUrl}
        onCommit={setAddress}
      />
      {moved && <Problem text={moved} />}
    </>
  )
  const speech = (
    <TextSetting
      id="ai-transcribe"
      title="Voice message model"
      hint="Turns speech into text when the speech model above is not on this computer."
      value={prefs.transcribeModel}
      validate={(v) => (v ? null : 'Enter a model name.')}
      onCommit={(v) => setPref('transcribeModel', v)}
    />
  )
  const language = (
    <TextSetting
      id="ai-language"
      title="Language"
      hint="Summaries and translations are written in this language."
      value={prefs.language}
      validate={(v) => (v ? null : 'Enter a language.')}
      onCommit={(v) => setPref('language', v)}
    />
  )

  return (
    <>
      <VoiceTextGroup />
      <Group
        title="AI help"
        hint="Summarise a chat, translate a message and get help with writing. You choose what does it, and until then it stays off."
      >
        {choice && (
          <Row
            id="ai-provider"
            title="What to use"
            hint="An online service with your own key, a model that runs on this computer, or the Claude plan you have in Claude Code."
            stacked
          >
            <Segmented
              label="What to use"
              value={helper ?? 'service'}
              options={[
                { value: 'service', label: 'Online service' },
                { value: 'local', label: 'On this computer' },
                { value: 'claude', label: 'Claude Code' },
              ]}
              onChange={(v) => setPref('aiProvider', v)}
            />
          </Row>
        )}
        {helper === 'local' && (
          <LocalModel>
            <CheckConnection key="local" />
          </LocalModel>
        )}
        {helper === 'claude' && (
          <ClaudeCode>
            <CheckConnection key="claude" />
          </ClaudeCode>
        )}
        {!helper &&
          (secrets ? (
            key
          ) : (
            <Row
              id="ai-key"
              title="AI key"
              hint={
                ai
                  ? 'Your computer does this for the browser, with the AI that you chose there. A key stays there.'
                  : 'Your computer does this for the browser, with Atrium open on it. Set up AI help there.'
              }
            />
          ))}
        <CompleteMessages ready={ai === true} />
        {secrets && !isWebVersion && <AnswersAhead />}
      </Group>
      {helper ? (
        <>
          <Group title="Language of the answers" summary={prefs.language} fold>
            {language}
          </Group>
          <Group
            title="Online service for voice messages"
            hint="Only for when the speech model above is not on this computer. A voice message then goes to this service."
            fold
          >
            {secrets && key}
            {service}
            {speech}
          </Group>
        </>
      ) : (
        <Group title="Service and models" summary={prefs.aiModel} fold>
          {service}
          <TextSetting
            id="ai-model"
            title="Model"
            hint="The model used for summaries and translations."
            value={prefs.aiModel}
            validate={(v) => (v ? null : 'Enter a model name.')}
            onCommit={(v) => setPref('aiModel', v)}
          />
          {speech}
          {language}
        </Group>
      )}
      {!isWebVersion && !sample && <AgentSettings />}
    </>
  )
}
