import { Check } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SecretName } from '@shared/ipc'
import { askAi } from '@/lib/ai'
import { useHasAi } from '@/lib/helper'
import { useVoiceText } from '@/lib/voiceText'
import { useStore } from '@/store'
import { isWebVersion } from '@/lib/web'
import { useAnswers } from '../mail/ready'
import { AgentSettings } from './Agents'
import { Group, Problem, Row, Switch, TextSetting, hasBridge } from './kit'
import { SpeechModelRow } from './SpeechModel'

export function SecretRow({
  id,
  name,
  title,
  hint,
  children,
}: {
  id: string
  name: SecretName
  title: string
  hint: string
  children?: React.ReactNode
}) {
  const aiUrl = useStore((s) => s.prefs.aiUrl)
  const [saved, setSaved] = useState<boolean | null>(null)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.atrium
      ?.hasSecret(name)
      .then(setSaved)
      .catch(() => setSaved(false))
  }, [name])

  const store = async (next: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.atrium?.setSecret(name, next, name === 'ai' ? aiUrl : undefined)
      setSaved(next !== '')
      setValue('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not store the key. Try again.')
    }
    setBusy(false)
  }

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
        <button type="submit" className="btn" disabled={busy || !value.trim()}>
          Save key
        </button>
        {saved && (
          <button type="button" className="btn" disabled={busy} onClick={() => void store('')}>
            Remove
          </button>
        )}
      </form>
      <span className="secret-state">
        {saved ? (
          <>
            <Check size={14} aria-hidden="true" /> Key saved on this computer
          </>
        ) : saved === false ? (
          'No key saved. This stays off until you add one.'
        ) : (
          ' '
        )}
      </span>
      {error && <Problem text={error} />}
      {children}
    </Row>
  )
}

const checkUrl = (v: string): string | null => {
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
      ? null
      : 'Use an address that starts with https://'
  } catch {
    return 'That is not a web address. Example: https://api.openai.com/v1'
  }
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
    <Group title="Answers to mail">
      <Switch
        id="answers-ahead"
        title="Prepare answers to new mail"
        hint="When a person writes you, that mail, its conversation and up to three mails you sent them before go to your AI service by themselves. The answer waits under Answers ready in Mail until you read and send it. Newsletters and automatic mail stay out, and it stops at 40 mails a day."
        checked={ahead}
        onChange={setAhead}
      />
    </Group>
  )
}

export function ExtrasSettings() {
  const prefs = useStore((s) => s.prefs)
  // An agent would be connected to a folder that is gone afterwards.
  const sample = useStore((s) => s.sample)
  const { setPref } = useStore.getState()
  const ai = useHasAi()
  const secrets = hasBridge('hasSecret') && hasBridge('setSecret')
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
    <>
      <VoiceTextGroup />
      <Group
        title="AI help"
        hint="Summarise a chat, translate a message and turn voice messages into text. It uses a service you choose, with your own key."
      >
        {secrets ? (
          <SecretRow
            id="ai-key"
            name="ai"
            title="AI key"
            hint="Stored encrypted by your operating system and kept for the service address you chose. If you change the address, save the key again. It is never shown again."
          >
            <div className="secret">
              <button
                type="button"
                className="btn"
                disabled={test.busy}
                onClick={() => void check()}
              >
                {test.busy ? 'Checking…' : 'Check the connection'}
              </button>
              {test.text &&
                (test.ok ? (
                  <span className="secret-state">{test.text}</span>
                ) : (
                  <Problem text={test.text} />
                ))}
            </div>
          </SecretRow>
        ) : (
          <Row
            title="AI key"
            hint={
              ai
                ? 'Your computer has a key and does this for the browser. The key stays there.'
                : 'Your computer does this for the browser, with Atrium open on it. Add the key there.'
            }
          />
        )}
      </Group>
      {secrets && !isWebVersion && <AnswersAhead />}
      <Group title="Service and models" fold>
        <TextSetting
          id="ai-url"
          title="Service address"
          hint="Any service that works like the OpenAI API."
          value={prefs.aiUrl}
          validate={checkUrl}
          onCommit={(v) => setPref('aiUrl', v)}
        />
        <TextSetting
          id="ai-model"
          title="Model"
          hint="The model used for summaries and translations."
          value={prefs.aiModel}
          validate={(v) => (v ? null : 'Enter a model name.')}
          onCommit={(v) => setPref('aiModel', v)}
        />
        <TextSetting
          id="ai-transcribe"
          title="Voice message model"
          hint="Turns speech into text when the speech model above is not on this computer."
          value={prefs.transcribeModel}
          validate={(v) => (v ? null : 'Enter a model name.')}
          onCommit={(v) => setPref('transcribeModel', v)}
        />
        <TextSetting
          id="ai-language"
          title="Language"
          hint="Summaries and translations are written in this language."
          value={prefs.language}
          validate={(v) => (v ? null : 'Enter a language.')}
          onCommit={(v) => setPref('language', v)}
        />
      </Group>
      {!isWebVersion && !sample && <AgentSettings />}
    </>
  )
}
