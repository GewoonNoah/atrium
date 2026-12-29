import { Check, Copy, ExternalLink } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { getClient } from '@/api/session'
import type { HandsfreePatch, HandsfreeStatus } from '@/api/types'
import { useCanTalk, useHands } from '@/lib/handsfree'
import { hasSecret, useComputerHears } from '@/lib/helper'
import { lookInCloud, useCloudKeys } from '@/lib/cloudKeys'
import { keysOf, showCombo } from '@/lib/hotkeys'
import { td, voiceLanguage } from '@/lib/i18n'
import { speak, voicesFor } from '@/lib/speech'
import { forgetNames } from '@/lib/voiceNames'
import { useVoiceText } from '@/lib/voiceText'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { QrImage } from './connect/Steps'
import { Group, Problem, Row, Segmented, Switch, TextSetting } from './kit'
import { SpeechModelRow } from './SpeechModel'

const RATES = [
  { value: 0.85, label: 'Slow' },
  { value: 1, label: 'Normal' },
  { value: 1.2, label: 'Fast' },
  { value: 1.5, label: 'Very fast' },
]

const message = (e: unknown): string =>
  (e instanceof Error && e.message) || 'That did not work. Try again.'

type Change = (patch: HandsfreePatch) => Promise<void>

/** Everything about hands-free. What the core keeps is read once and after every change. */
export function HandsfreeSettings() {
  return useCanTalk() ? <All /> : <OnlyInCloud />
}

/** In a browser that shows the chats of a computer. */
function OnlyInCloud() {
  return (
    <Group title="Hands-free">
      <Row
        id="hf-on"
        title="Works with your chats in the Cloud"
        hint="This browser shows the chats of a computer, and hands-free of a computer only works in the app on it."
      >
        <button
          type="button"
          className="btn"
          onClick={() => useStore.getState().openSettings('cloud')}
        >
          About the Cloud
        </button>
      </Row>
    </Group>
  )
}

function All() {
  const [status, setStatus] = useState<HandsfreeStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    getClient()
      .handsfree()
      .then(setStatus)
      .catch(() => setError('Could not read this setting.'))
  }, [])

  const change = useCallback<Change>(async (patch) => {
    setError(null)
    try {
      const next = await getClient().setHandsfree(patch)
      setStatus(next)
      useHands.setState({ language: next.lang || voiceLanguage })
    } catch (e) {
      setError(message(e))
    }
  }, [])

  return (
    <>
      {isWebVersion ? <Browser /> : <Computer />}
      {status && <Talking status={status} change={change} />}
      {status && !status.cloud && (
        <>
          <T3Code status={status} change={change} />
          <Phone status={status} change={change} setStatus={setStatus} />
          <Push status={status} change={change} />
        </>
      )}
      {error && <Problem text={error} />}
    </>
  )
}

function Browser() {
  const on = useHands((h) => h.on)
  const wake = useHands((h) => h.choices.wake)
  const keys = useStore((s) => keysOf('handsfree', s.prefs.hotkeys))
  const { choose, toggle } = useHands.getState()
  const key = useCloudKeys((s) => s.keys?.ai)
  const computer = useComputerHears()
  const lent = key === false && computer === true
  useEffect(() => void lookInCloud(), [])

  return (
    <Group
      title="On this device"
      hint={
        lent
          ? 'Atrium says new messages out loud and you answer by voice, about the accounts in the Cloud. Your computer turns what you say into text, so you need no AI key while it is on with Atrium open. Keep this page open too. In the app on your computer hands-free also knows your mail, your agents and the networks of that computer.'
          : 'Atrium says new messages out loud and you answer by voice, about the accounts in the Cloud. What you say goes to your AI service to become text. Keep this page open. In the app on your computer hands-free also knows your mail, your agents and the networks of that computer.'
      }
    >
      <Switch
        id="hf-on"
        title="Hands-free"
        hint={
          keys
            ? `${showCombo(keys)} starts talking. The browser asks whether Atrium may use your microphone.`
            : 'The browser asks whether Atrium may use your microphone.'
        }
        checked={on}
        onChange={toggle}
      />
      {key === false && computer === false && (
        <Row
          title="Atrium cannot hear you yet"
          hint="Open Atrium on your computer: download the speech model there, and turn on Open this computer elsewhere. An AI key in the Cloud works as well, also while your computer is off. Without either you can type, and Atrium still speaks."
        >
          <button
            type="button"
            className="btn"
            onClick={() => useStore.getState().openSettings('extras')}
          >
            Add a key
          </button>
        </Row>
      )}
      <Switch
        id="hf-wake"
        title="Listen for “Atrium”"
        hint={
          lent
            ? 'Say “Atrium” to start, without a key. While this is on, everything that is said near your microphone goes to your computer to become text. Without the speech model there it goes on to your AI service, which can cost money. Off by default.'
            : 'Say “Atrium” to start, without a key. While this is on, everything that is said near your microphone goes to your AI service, which can cost money. Off by default.'
        }
        checked={wake}
        onChange={(next) => choose({ wake: next })}
      />
    </Group>
  )
}

function Computer() {
  const on = useHands((h) => h.on)
  const choices = useHands((h) => h.choices)
  const { choose, toggle } = useHands.getState()
  const [key, setKey] = useState<boolean | null>(null)
  const aiUrl = useStore((s) => s.prefs.aiUrl)
  const here = useVoiceText((s) => s.model.status === 'ready')
  useEffect(() => {
    void hasSecret('ai').then(setKey, () => setKey(null))
  }, [])
  // A speech service on this computer needs no key.
  const deaf = !here && key === false && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(aiUrl)

  return (
    <Group
      title="At this computer"
      hint={
        here
          ? 'Atrium says new messages out loud and you answer by voice, through your headphones or speakers. The speech model turns what you say into text on this computer: the recording goes nowhere. You can talk through Atrium to interrupt it.'
          : 'Atrium says new messages out loud and you answer by voice, through your headphones or speakers. What you say goes to the AI service under AI and speech to become text, unless you download the speech model there.'
      }
    >
      <Switch
        id="hf-on"
        title="Hands-free"
        hint={`${showCombo('mod+shift+space')} starts talking, in every app while this is on.`}
        checked={on}
        onChange={toggle}
      />
      {deaf && (
        <SpeechModelRow
          title="Atrium cannot hear you yet"
          hint="Download the speech model: 660 MB, once. It turns your voice into text on this computer, and voice messages too. An AI key works as well. Without either you can type, and Atrium still speaks."
        >
          <button
            type="button"
            className="btn"
            onClick={() => useStore.getState().openSettings('extras')}
          >
            Add a key
          </button>
        </SpeechModelRow>
      )}
      {!here && !deaf && (
        <SpeechModelRow
          title="Hear you on this computer, for free"
          hint="Download the speech model: 660 MB, once. What you say then stays on this computer and costs nothing, and it knows the names of your chats. Until then your AI service does this."
        />
      )}
      <Switch
        id="hf-wake"
        title="Listen for “Atrium”"
        hint={
          here
            ? 'Say “Atrium” to start, without a key. While this is on, the speech model listens to everything that is said near your microphone. That stays on this computer, but uses about 2 GB of memory all the time. Off by default.'
            : 'Say “Atrium” to start, without a key. While this is on, everything that is said near your microphone goes to your AI service, which can cost money. Off by default.'
        }
        checked={choices.wake}
        onChange={(wake) => choose({ wake })}
      />
      <Switch
        id="hf-auto"
        title="Turn on when Atrium starts"
        checked={choices.auto}
        onChange={(auto) => choose({ auto })}
      />
    </Group>
  )
}

function Talking({ status, change }: { status: HandsfreeStatus; change: Change }) {
  const choices = useHands((h) => h.choices)
  const language = useHands((h) => h.language)
  const here = useVoiceText((s) => s.model.status === 'ready')
  const { choose } = useHands.getState()
  const [voices, setVoices] = useState(() => voicesFor(language))
  useEffect(() => {
    // The list comes a moment after it is asked for.
    const read = (): void => setVoices(voicesFor(language))
    read()
    window.speechSynthesis?.addEventListener('voiceschanged', read)
    return () => window.speechSynthesis?.removeEventListener('voiceschanged', read)
  }, [language])

  const test = (voice: string, rate: number): void =>
    void speak(
      language === 'nl'
        ? 'Zo klinkt Atrium. Sanne zegt: ik ben er om acht uur.'
        : 'This is how Atrium sounds. Sanne says: I will be there at eight.',
      { language, voice, rate, going: () => true },
    )

  return (
    <Group title="Talking" hint="On every device: your computer, phone, watch and earbuds." fold>
      <Row
        id="hf-voice"
        title="Language"
        hint="Atrium understands Dutch and English commands. This is what it speaks and listens for."
      >
        <Segmented
          label="Language"
          value={status.lang}
          options={[
            { value: '', label: 'As the app' },
            { value: 'nl', label: 'Nederlands' },
            { value: 'en', label: 'English' },
          ]}
          onChange={(lang) => void change({ lang })}
        />
      </Row>
      <Row
        title={isWebVersion ? 'Voice on this device' : 'Voice on this computer'}
        hint={
          isWebVersion
            ? 'The voices of this device. Voices that send the text to someone else are left out.'
            : 'The voices of your system.'
        }
      >
        <select
          className="input field"
          aria-label={isWebVersion ? 'Voice on this device' : 'Voice on this computer'}
          value={choices.voice}
          onChange={(e) => {
            choose({ voice: e.target.value })
            test(e.target.value, choices.rate)
          }}
        >
          <option value="">Choose for me</option>
          {voices.map((v) => (
            <option key={v.voiceURI} value={v.voiceURI}>
              {v.name}
            </option>
          ))}
        </select>
      </Row>
      <Row title="Speed">
        <Segmented
          label="Speed"
          value={choices.rate}
          options={RATES}
          onChange={(rate) => {
            choose({ rate })
            test(choices.voice, rate)
          }}
        />
      </Row>
      <Switch
        title="Read back before sending"
        hint="Atrium says who gets what, and waits for your yes. Speech is sometimes heard wrong, so keep this on. Deleting a message and starting an agent always ask."
        checked={status.confirm}
        onChange={(confirm) => void change({ confirm })}
      />
      <Switch
        title="Say new messages out loud"
        hint="Only from chats that may notify you. Reading out loud never sends a read receipt."
        checked={status.messages}
        onChange={(messages) => void change({ messages })}
      />
      <Switch
        title="Understand more with AI"
        hint={
          isWebVersion
            ? 'When Atrium does not know a command, an AI gets those words to work it out: your AI service with a key in the Cloud, or without one the AI that you chose on your computer, such as Claude Code. Voice messages from others become text the same way when you ask to hear them.'
            : here
              ? 'When Atrium does not know a command, your AI service gets those words to work it out. Voice messages from others are read to you too, with the speech model on this computer. Atrium has to be open.'
              : 'When Atrium does not know a command, your AI service gets those words to work it out. Voice messages from others go there too, to read them to you. Atrium has to be open.'
        }
        checked={status.ai}
        onChange={(ai) => void change({ ai })}
      />
      {!here && (
        <Switch
          title="Tell your AI service the names of your contacts"
          hint="It then writes names as you do, instead of a word that sounds like them. With everything you say, the names of your 50 latest chats go along. No messages or numbers."
          checked={status.names}
          onChange={(names) => void change({ names }).then(forgetNames)}
        />
      )}
    </Group>
  )
}

function T3Code({ status, change }: { status: HandsfreeStatus; change: Change }) {
  const [projects, setProjects] = useState<{ id: string; title: string }[]>([])
  useEffect(() => {
    if (!status.t3) return
    getClient()
      .voiceProjects()
      .then((r) => setProjects(r.projects))
      .catch(() => undefined)
  }, [status.t3])

  return (
    <Group
      title="T3 Code"
      fold
      hint="Say “send this to T3 Code” after a message. When the agent is done you hear what it did, and you can send that to the person who asked."
    >
      <Switch
        id="hf-agents"
        title="Start agents in T3 Code by voice"
        hint={
          status.t3
            ? 'A new agent works with the permissions that T3 Code gives new threads. Normally that is full access: it changes files and runs commands without asking. The message of someone else goes along, so listen to what is read back before you say yes.'
            : 'T3 Code is not on this computer. Install it to use this.'
        }
        checked={status.agents}
        disabled={!status.t3 && !status.agents}
        onChange={(agents) => void change({ agents })}
      />
      {status.agents && projects.length > 0 && (
        <Row
          title="Project"
          hint="Used when you name none. You can also say “in project” and a name."
        >
          <select
            className="input field"
            aria-label="Project"
            value={projects.some((p) => p.id === status.project) ? status.project : ''}
            onChange={(e) => void change({ project: e.target.value })}
          >
            <option value="">Ask me every time</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </Row>
      )}
    </Group>
  )
}

function CopyRow({ title, hint, text }: { title: string; hint: ReactNode; text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Row title={title} hint={hint} stacked>
      <pre className="agent-setup" tabIndex={0} aria-label={title}>
        {text}
      </pre>
      <div className="secret">
        <button
          type="button"
          className="btn"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true)
              setTimeout(() => setCopied(false), 2000)
            })
          }
        >
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
    </Row>
  )
}

function Phone({
  status,
  change,
  setStatus,
}: {
  status: HandsfreeStatus
  change: Change
  setStatus: (s: HandsfreeStatus) => void
}) {
  const [way, setWay] = useState<'tailscale' | 'cloudflare'>('tailscale')
  const [check, setCheck] = useState<{ ok: boolean; text: string } | null>(null)
  const [checking, setChecking] = useState(false)
  const local = `http://127.0.0.1:${status.port}`

  const test = async (): Promise<void> => {
    setChecking(true)
    setCheck(null)
    try {
      await getClient().checkHandsfreeAddress()
      setCheck({ ok: true, text: 'It works. Now scan the code with your phone.' })
    } catch (e) {
      setCheck({ ok: false, text: message(e) })
    }
    setChecking(false)
  }

  return (
    <Group
      title="On the go"
      hint="Talk to Atrium with Siri on AirPods, Apple Watch, iPhone and HomePod, or with the hands-free page on Android. Your computer has to be on, with Atrium running."
    >
      <Switch
        id="hf-phone"
        title="Use your phone, watch and AirPods"
        hint="Opens a small page on this computer, with a key of its own. Nobody else can reach it until you give it an address below."
        checked={status.phone}
        onChange={(phone) => void change({ phone })}
      />
      {status.phone && (
        <>
          {status.problem && (
            <div className="srow">
              <Problem text={status.problem} />
            </div>
          )}
          <TextSetting
            title="Port"
            hint="Only change this when another program uses it."
            value={String(status.port)}
            validate={(v) =>
              /^\d+$/.test(v) && Number(v) >= 1024 && Number(v) <= 65535
                ? null
                : 'Choose a port from 1024 to 65535'
            }
            onCommit={(v) => void change({ port: Number(v) })}
          />
          <Row
            title="1. Make it reachable"
            hint={
              way === 'tailscale'
                ? 'Install Tailscale, sign in and run this once. The address works everywhere, also for a watch without a phone near it. It is on the internet, and only your key opens it.'
                : 'Install cloudflared and run this. Without an account the address changes every time you start it; with a domain at Cloudflare it can stay the same.'
            }
            stacked
          >
            <div className="hands-link">
              <Segmented
                label="Way to make it reachable"
                value={way}
                options={[
                  { value: 'tailscale', label: 'Tailscale' },
                  { value: 'cloudflare', label: 'Cloudflare' },
                ]}
                onChange={setWay}
              />
            </div>
          </Row>
          <CopyRow
            title="Command"
            hint="Run this in a terminal on this computer."
            text={
              way === 'tailscale'
                ? `tailscale funnel --bg ${status.port}`
                : `cloudflared tunnel --url ${local}`
            }
          />
          <TextSetting
            title="2. Your address"
            hint="The https address that the command shows."
            value={status.address}
            placeholder="https://"
            onCommit={(address) => {
              setCheck(null)
              void change({ address })
            }}
          />
          {status.address && (
            <Row title="3. Check it">
              <button type="button" className="btn" disabled={checking} onClick={() => void test()}>
                {checking ? 'Checking…' : 'Check the address'}
              </button>
              {check &&
                (check.ok ? (
                  <span className="secret-state">{check.text}</span>
                ) : (
                  <Problem text={check.text} />
                ))}
            </Row>
          )}
          {status.address && (
            <Row
              title="4. Open it on your phone"
              hint="Scan this with the camera. The page explains how to set up Siri or Android, step by step. The code holds your key: show it to nobody."
              stacked
            >
              <Code text={`${status.address}/#k=${status.key}`} />
            </Row>
          )}
          {status.address && (
            <Row
              title="Start by itself at a new message"
              hint={
                status.messages
                  ? 'Your phone can begin to talk when a message comes in, and you answer at once. Set it up on your phone: open the page, tap “Siri and Android” and follow the steps. An iPhone needs iOS 27, Android the app MacroDroid.'
                  : 'Turn on “Say new messages out loud” above to use this.'
              }
            />
          )}
          <Row
            title="On this computer, in a browser"
            hint="The same page in Chrome or Edge. The browser turns your voice into text, so this needs no AI key."
          >
            <a className="btn" href={`${local}/#k=${status.key}`} target="_blank" rel="noreferrer">
              <ExternalLink size={14} aria-hidden="true" /> Open
            </a>
          </Row>
          <Row
            title="Lost a phone?"
            hint="A new key locks out every device. Set up the ones you still use again."
          >
            <button
              type="button"
              className="btn"
              onClick={() => void getClient().newHandsfreeKey().then(setStatus)}
            >
              Make a new key
            </button>
          </Row>
        </>
      )}
    </Group>
  )
}

function Code({ text }: { text: string }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="hands-link">
      {shown && <QrImage data={text} />}
      <button type="button" className="btn" onClick={() => setShown(!shown)}>
        {shown ? 'Hide the code' : 'Show the code'}
      </button>
    </div>
  )
}

function Push({ status, change }: { status: HandsfreeStatus; change: Change }) {
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  return (
    <Group
      title="Notifications on your phone"
      hint="Through the free app ntfy. With Announce Notifications on your iPhone, Siri reads them in your AirPods by itself."
    >
      <Switch
        id="hf-push"
        title="Notify my phone"
        hint="When an agent is done, stops, or has a question."
        checked={status.push}
        onChange={(push) => void change({ push })}
      />
      {status.push && (
        <>
          <CopyRow
            title="Topic"
            hint="Install ntfy on your phone and subscribe to this topic. Who knows it can read along, so keep it to yourself."
            text={status.push_topic}
          />
          <TextSetting
            title="Server"
            hint="ntfy.sh, or a server of your own."
            value={status.push_server}
            onCommit={(push_server) => void change({ push_server })}
          />
          <Switch
            title="Also for new messages"
            checked={status.push_messages}
            onChange={(push_messages) => void change({ push_messages })}
          />
          <Switch
            title="Put the text in the notification"
            hint="Then you hear at once what it is about. The server can read that text too. Without this it only says that there is news."
            checked={status.push_text}
            onChange={(push_text) => void change({ push_text })}
          />
          <Row title="Try it">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setResult(null)
                getClient()
                  .testHandsfreePush()
                  .then(
                    () => setResult({ ok: true, text: 'Sent. Look at your phone.' }),
                    (e: unknown) => setResult({ ok: false, text: message(e) }),
                  )
              }}
            >
              Send a test
            </button>
            {result &&
              (result.ok ? (
                <span className="secret-state">{td(result.text)}</span>
              ) : (
                <Problem text={result.text} />
              ))}
          </Row>
        </>
      )}
    </Group>
  )
}
