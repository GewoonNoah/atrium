import { LocateFixed, MapPin, Plus, Search, Settings, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError } from '@/api/client'
import { getClient } from '@/api/session'
import type { FoundAddress, GeoLocation, Outgoing } from '@/api/types'
import { summarize } from '@/lib/ai'
import { uiLanguage } from '@/lib/i18n'
import { isComposing } from '@/lib/keys'
import { mapUrl, parseLocation } from '@/lib/location'
import { whereAmI } from '@/lib/whereAmI'
import { mergeTimeline } from '@/store/selectors'
import { useStore } from '@/store'
import type { ConfirmChoice } from '@/store/types'
import {
  useConversationByKey,
  Buttons,
  Empty,
  Loading,
  Modal,
  closeDialog,
  focusSubmit,
  useAction,
} from './kit'
import { useAiUrl, useHasAi } from '@/lib/helper'

// ---- poll ----------------------------------------------------------------------------------

const MIN_OPTIONS = 2
const POLL_MAX = 12

export function PollDialog({ chatId, out }: { chatId: string; out: Partial<Outgoing> }) {
  const caps = useStore((s) => s.chats[chatId]?.capabilities)
  const max = Math.min(POLL_MAX, caps?.poll_max_options || POLL_MAX)
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState(['', ''])
  const [multiple, setMultiple] = useState(false)
  const fields = useRef<(HTMLInputElement | null)[]>([])
  const focusNext = useRef<number | null>(null)

  useEffect(() => {
    if (focusNext.current === null) return
    fields.current[focusNext.current]?.focus()
    focusNext.current = null
  }, [options.length])

  // A network without polls gets the poll as a numbered list, which nobody can vote on.
  const native = !!caps?.polls
  const filled = options.map((o) => o.trim()).filter(Boolean)
  const unique = new Set(filled.map((o) => o.toLowerCase())).size === filled.length
  const valid = question.trim() !== '' && filled.length >= MIN_OPTIONS && unique
  const forcedMultiple = !!caps?.poll_multiple_only

  const setOption = (i: number, value: string): void =>
    setOptions((list) => list.map((o, j) => (j === i ? value : o)))

  const send = (): void => {
    if (!valid) return
    void useStore
      .getState()
      .sendPoll(
        chatId,
        { question: question.trim(), options: filled, multiple: multiple || forcedMultiple },
        out,
      )
    closeDialog()
  }

  const onOptionKey = (e: React.KeyboardEvent, i: number): void => {
    if (e.key !== 'Enter' || isComposing(e.nativeEvent)) return
    if (e.ctrlKey || e.metaKey) return // submits the form
    e.preventDefault()
    if (i < options.length - 1) fields.current[i + 1]?.focus()
    else if (options[i]?.trim() && options.length < max) {
      focusNext.current = i + 1
      setOptions((list) => [...list, ''])
    } else if (valid) send()
  }

  return (
    <Modal
      label="Create poll"
      title="Create a poll"
      sub={
        !native
          ? 'This network has no polls, so it goes as a numbered list. People answer in the chat.'
          : unique || filled.length < 2
            ? 'Everyone in the chat can vote.'
            : undefined
      }
      width={440}
      onClose={closeDialog}
      onSubmit={send}
      error={!unique ? 'Each answer needs to be different.' : null}
      foot={<Buttons onClose={closeDialog} label="Send poll" disabled={!valid} />}
    >
      <label className="when-field">
        <span>Question</span>
        <input
          className="input"
          data-autofocus
          value={question}
          maxLength={255}
          placeholder="What do you want to ask?"
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing(e.nativeEvent) && !valid) {
              e.preventDefault()
              fields.current[0]?.focus()
            }
          }}
        />
      </label>
      <div className="dlg-options">
        <span className="dlg-label">Answers</span>
        {options.map((o, i) => (
          <div key={i} className="dlg-row">
            <input
              ref={(el) => {
                fields.current[i] = el
              }}
              className="input"
              aria-label={`Answer ${i + 1}`}
              value={o}
              maxLength={100}
              placeholder={`Answer ${i + 1}`}
              onChange={(e) => setOption(i, e.target.value)}
              onKeyDown={(e) => onOptionKey(e, i)}
            />
            {options.length > MIN_OPTIONS && (
              <button
                type="button"
                className="icon-btn"
                aria-label={`Remove answer ${i + 1}`}
                onClick={() => setOptions((list) => list.filter((_, j) => j !== i))}
              >
                <X size={16} />
              </button>
            )}
          </div>
        ))}
        {options.length < max && (
          <button
            type="button"
            className="btn dlg-add"
            onClick={() => {
              focusNext.current = options.length
              setOptions((list) => [...list, ''])
            }}
          >
            <Plus size={15} /> Add answer
          </button>
        )}
        <p className="dlg-meta">
          {options.length} of {max} answers. Enter in the last answer adds another.
        </p>
      </div>
      {!native ? null : forcedMultiple ? (
        <p className="dlg-note">This network always lets people choose more than one answer.</p>
      ) : (
        <label className="dlg-check">
          <input
            type="checkbox"
            checked={multiple}
            onChange={(e) => setMultiple(e.target.checked)}
          />
          <span>Allow more than one answer</span>
        </label>
      )}
    </Modal>
  )
}

// ---- location ------------------------------------------------------------------------------

const NAME_MAX = 100

function degrees(value: number, plus: string, minus: string): string {
  return `${Math.abs(value).toFixed(5)}° ${value >= 0 ? plus : minus}`
}

/** A quiet stand-in for a map: a grid that moves with the place, so nothing is fetched. */
function PlacePreview({ place }: { place: GeoLocation }) {
  const dx = ((place.lng % 1) + 1) % 1
  const dy = ((place.lat % 1) + 1) % 1
  return (
    <div className="dlg-map">
      <svg viewBox="0 0 200 110" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {Array.from({ length: 9 }, (_, i) => (
          <line key={`v${i}`} x1={(i + dx) * 25} y1="0" x2={(i + dx) * 25} y2="110" />
        ))}
        {Array.from({ length: 6 }, (_, i) => (
          <line key={`h${i}`} x1="0" y1={(i + dy) * 22} x2="200" y2={(i + dy) * 22} />
        ))}
      </svg>
      <MapPin size={30} aria-hidden="true" />
    </div>
  )
}

/** A found place in one line, for in the field. */
const labelOf = (found: FoundAddress): string =>
  found.detail ? `${found.name}, ${found.detail}` : found.name

export function LocationDialog({ chatId }: { chatId: string }) {
  // A network without locations gets a map link instead.
  const native = useStore((s) => !!s.chats[chatId]?.capabilities.location)
  const [input, setInput] = useState('')
  const [name, setName] = useState('')
  /** The name came along with a choice, so the next choice may replace it. */
  const [ownName, setOwnName] = useState(false)
  const [chosen, setChosen] = useState<(GeoLocation & { accuracy?: number }) | null>(null)
  const [results, setResults] = useState<FoundAddress[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [locating, setLocating] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const { busy, error, setError, run } = useAction()
  /** Changes with everything the person does, so that a late answer does not undo that. */
  const turn = useRef(0)
  useEffect(() => () => void turn.current++, [])

  const text = input.trim()
  const parsed = useMemo(() => (text ? parseLocation(text) : null), [text])
  const place = chosen ?? parsed
  const isLink = /^\S+:\/\//.test(text)
  const canSearch = !place && !isLink && text.length > 1

  const startOver = (): number => {
    setChosen(null)
    setResults(null)
    setSearching(false)
    setLocating(false)
    setProblem(null)
    setError(null)
    // The name of the last choice does not belong to the next place.
    if (!ownName) setName('')
    return ++turn.current
  }

  const search = async (): Promise<void> => {
    if (!canSearch || searching) return
    const mine = startOver()
    setSearching(true)
    try {
      const found = await getClient().findPlaces(text, uiLanguage)
      if (mine === turn.current) setResults(found)
    } catch (e) {
      if (mine === turn.current)
        // An Atrium elsewhere that is older does not know the search yet.
        setProblem(
          e instanceof ApiError && e.status !== 404
            ? e.message
            : 'Could not search for places. Try again, or paste a map link.',
        )
    } finally {
      if (mine === turn.current) setSearching(false)
    }
  }

  const choose = (found: FoundAddress): void => {
    startOver()
    setInput(labelOf(found))
    setChosen({ lat: found.lat, lng: found.lng })
    if (!ownName) setName(found.name.slice(0, NAME_MAX))
    focusSubmit()
  }

  const locate = async (): Promise<void> => {
    const mine = startOver()
    setLocating(true)
    try {
      const here = await whereAmI()
      if (mine !== turn.current || !here) return
      setInput('')
      setChosen(here)
    } catch (e) {
      if (mine === turn.current) setProblem((e as Error).message)
    } finally {
      if (mine === turn.current) setLocating(false)
    }
  }

  const send = (): void => {
    if (!place) return void search()
    const { lat, lng } = place
    void run(async () => {
      await useStore.getState().sendLocation(chatId, { lat, lng, name: name.trim() || undefined })
      closeDialog()
    }, 'Could not send the location. Try again.')
  }

  return (
    <Modal
      label="Share a location"
      title="Share a location"
      sub={
        native
          ? 'Search for an address or place, or paste a link from a map app.'
          : 'Search for an address or place, or paste a link from a map app. This network has no locations, so it goes as a map link.'
      }
      width={440}
      onClose={closeDialog}
      onSubmit={send}
      busy={busy}
      error={
        error ??
        (isLink && !place
          ? 'No coordinates found in that. Try another map link, or search for the address.'
          : problem)
      }
      foot={
        <Buttons
          onClose={closeDialog}
          label="Send location"
          busy={busy}
          busyLabel="Sending…"
          disabled={!place}
        />
      }
    >
      <div className="when-field">
        <label htmlFor="place-search">Address, place or map link</label>
        <div className="dlg-row">
          <input
            id="place-search"
            className="input"
            data-autofocus
            value={input}
            maxLength={2000}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={isLink && !place}
            placeholder="Dam 1, Amsterdam"
            onChange={(e) => {
              startOver()
              setInput(e.target.value)
            }}
            onKeyDown={(e) => {
              // The button to send is off until there is a place, and Enter does nothing then.
              if (e.key !== 'Enter' || place || isComposing(e.nativeEvent)) return
              e.preventDefault()
              void search()
            }}
          />
          <button
            type="button"
            className="btn"
            disabled={!canSearch || searching}
            onClick={() => void search()}
          >
            <Search size={15} /> {searching ? 'Searching…' : 'Search'}
          </button>
        </div>
      </div>
      {results && (
        <div className="dlg-places">
          {results.length ? (
            <div role="group" aria-label="Places found">
              {results.map((found) => (
                <button
                  key={`${found.lat},${found.lng}`}
                  type="button"
                  className="menu-item"
                  onClick={() => choose(found)}
                >
                  <MapPin size={16} aria-hidden="true" />
                  <span>
                    <b>{found.name}</b>
                    {found.detail && <small>{found.detail}</small>}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p role="status">Nothing found. Add the town, or write it another way.</p>
          )}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            Search by Photon, © OpenStreetMap contributors
          </a>
        </div>
      )}
      <button
        type="button"
        className="btn dlg-add"
        disabled={locating}
        onClick={() => void locate()}
      >
        <LocateFixed size={15} /> {locating ? 'Looking…' : 'Use my location'}
      </button>
      {place && (
        <div className="dlg-preview">
          <PlacePreview place={place} />
          <b>
            {degrees(place.lat, 'N', 'S')}, {degrees(place.lng, 'E', 'W')}
          </b>
          {chosen?.accuracy !== undefined && (
            <span>{`Accurate to about ${Math.max(1, Math.round(chosen.accuracy))} m`}</span>
          )}
          <a href={mapUrl(place)} target="_blank" rel="noreferrer">
            Check it on a map
          </a>
        </div>
      )}
      <label className="when-field">
        <span>Name (optional)</span>
        <input
          className="input"
          value={name}
          maxLength={NAME_MAX}
          placeholder="Where is this?"
          onChange={(e) => {
            setName(e.target.value)
            setOwnName(e.target.value !== '')
          }}
        />
      </label>
    </Modal>
  )
}

// ---- summary -------------------------------------------------------------------------------

type Scope = 'last' | 'unread'
const LAST = 60
const MAX_CHARS = 12_000

function aiHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function SummaryDialog({ chatKey }: { chatKey: string }) {
  const conversation = useConversationByKey(chatKey)
  const lists = useStore((s) => s.messages)
  const aiUrl = useAiUrl()
  const openedUnread = useStore((s) => (s.activeKey === chatKey ? s.openedUnread : 0))
  const configured = useHasAi()
  const [scope, setScope] = useState<Scope>(openedUnread > 0 ? 'unread' : 'last')
  const [result, setResult] = useState<string | null>(null)
  const { busy, error, run } = useAction()

  useEffect(() => {
    if (conversation && conversation.chatIds.every((id) => !lists[id])) {
      void useStore.getState().loadTimeline(chatKey)
    }
  }, [chatKey, conversation, lists])

  const messages = useMemo(() => {
    if (!conversation) return []
    const all = mergeTimeline(conversation.chatIds.map((id) => lists[id])).filter(
      (m) =>
        (m.kind === 'text' || m.kind === 'media') &&
        !m.deleted &&
        (m.text || m.attachments.length > 0),
    )
    return scope === 'unread' && openedUnread > 0 ? all.slice(-openedUnread) : all.slice(-LAST)
  }, [conversation, lists, scope, openedUnread])

  const transcript = useMemo(() => {
    const lines = messages.map(
      (m) => `${m.sender.is_me ? 'Me' : m.sender.name}: ${m.text || '[attachment]'}`,
    )
    let text = lines.join('\n')
    if (text.length > MAX_CHARS) text = text.slice(text.length - MAX_CHARS)
    return text
  }, [messages])

  if (!conversation) return null

  const go = (): void => {
    if (!transcript) return
    void run(async () => {
      setResult(await summarize(transcript))
    }, 'Could not get a summary. Check the AI settings and try again.')
  }

  // A model on this computer needs no key.
  const notReady = configured === false
  const host = aiHost(aiUrl)

  return (
    <Modal
      label="Summarise this chat"
      title={`Summarise ${conversation.title}`}
      width={480}
      onClose={closeDialog}
      onSubmit={result ? closeDialog : go}
      busy={busy}
      error={error}
      foot={
        result ? (
          <>
            <button type="button" className="btn" onClick={() => setResult(null)}>
              Back
            </button>
            <button type="submit" className="btn primary">
              Done
            </button>
          </>
        ) : (
          <Buttons
            onClose={closeDialog}
            label="Summarise"
            busy={busy}
            busyLabel="Reading…"
            disabled={notReady || configured === null || messages.length === 0}
          />
        )
      }
    >
      {notReady ? (
        <div className="dlg-notice">
          <p>
            Summaries need an AI service of your own. It is optional and off until you add a key.
          </p>
          <button
            type="button"
            className="btn"
            onClick={() => useStore.getState().openSettings('extras')}
          >
            <Settings size={15} /> Open AI settings
          </button>
        </div>
      ) : result ? (
        <div className="dlg-summary">
          {result
            .split('\n')
            .filter(Boolean)
            .map((line, i) => (
              <p key={i}>{line.replace(/^[-*•]\s*/, '')}</p>
            ))}
        </div>
      ) : (
        <>
          {openedUnread > 0 && (
            <div className="dlg-tabs" role="tablist" aria-label="Which messages">
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'unread'}
                onClick={() => setScope('unread')}
              >
                {openedUnread} new
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={scope === 'last'}
                onClick={() => setScope('last')}
              >
                Last {LAST}
              </button>
            </div>
          )}
          {messages.length === 0 ? (
            conversation.chatIds.some((id) => lists[id]) ? (
              <Empty>There are no messages to summarise yet.</Empty>
            ) : (
              <Loading text="Loading messages…" />
            )
          ) : (
            <p>
              {messages.length} {messages.length === 1 ? 'message' : 'messages'} will be read.
            </p>
          )}
          <p className="dlg-notice-line">
            The text of these messages is sent to your AI service ({host}). Nothing is sent until
            you press Summarise.
          </p>
        </>
      )}
    </Modal>
  )
}

// ---- confirm -------------------------------------------------------------------------------

export function ConfirmDialog({
  title,
  text,
  action,
  danger,
  also,
  choices,
  run,
}: {
  title: string
  text: string
  action: string
  danger?: boolean
  also?: string
  choices?: ConfirmChoice[]
  run: (also?: boolean, choice?: string) => Promise<void> | void
}) {
  const [ticked, setTicked] = useState(false)
  const [picked, setPicked] = useState(choices?.[0]?.id)
  const { busy, error, run: go } = useAction()
  const extra = also ?? choices?.find((x) => x.id === picked)?.also
  const confirm = (): void =>
    void go(async () => {
      await run(ticked && !!extra, picked)
      if (useStore.getState().dialog?.type === 'confirm') closeDialog()
    })
  return (
    <Modal
      label={title}
      title={title}
      sub={text}
      width={420}
      onClose={closeDialog}
      onSubmit={confirm}
      busy={busy}
      error={error}
      foot={
        <>
          <button
            type="button"
            className="btn"
            data-autofocus={danger ? '' : undefined}
            onClick={closeDialog}
          >
            Cancel
          </button>
          <button
            type="submit"
            className={`btn ${danger ? 'danger solid' : 'primary'}`}
            data-autofocus={danger ? undefined : ''}
            disabled={busy}
          >
            {busy ? `${action}…` : action}
          </button>
        </>
      }
    >
      {choices ? (
        <div className="dlg-choices" role="radiogroup" aria-label={title}>
          {choices.map((x) => (
            <label key={x.id} className="dlg-check">
              <input
                type="radio"
                name="confirm-choice"
                checked={picked === x.id}
                onChange={() => setPicked(x.id)}
              />
              <span>
                {x.label}
                <small>{x.text}</small>
              </span>
            </label>
          ))}
        </div>
      ) : null}
      {extra ? (
        <label className="dlg-check">
          <input type="checkbox" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          <span>{extra}</span>
        </label>
      ) : null}
    </Modal>
  )
}
