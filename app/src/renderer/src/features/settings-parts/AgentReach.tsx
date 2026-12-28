import { useEffect, useState } from 'react'
import { getClient } from '@/api/session'
import { Problem, Row, Segmented } from './kit'

interface Place {
  id: string
  name: string
  /** The address or the account, because names are not unique. */
  of: string
}

const TEXTS = {
  mailboxes: {
    title: 'Which mailboxes agents may use',
    every: 'All mailboxes',
    all: 'All mailboxes, also ones that you add later.',
    some: 'Agents see nothing of the other mailboxes, only how many there are. A mailbox that you add later stays closed until you choose it here.',
    none: 'You chose no mailbox, so agents see no mail.',
    empty: 'You have no mailboxes yet.',
  },
  calendars: {
    title: 'Which calendars agents may use',
    every: 'All calendars',
    all: 'All calendars, also ones that you add later.',
    some: 'Agents see nothing of the other calendars, only how many there are. A calendar that you add later stays closed until you choose it here.',
    none: 'You chose no calendar, so agents see no events.',
    empty: 'You have no calendars yet.',
  },
}

const load = {
  mailboxes: async (): Promise<Place[]> =>
    (await getClient().mail.mailboxes()).map((m) => ({ id: m.id, name: m.name, of: m.email })),
  calendars: async (): Promise<Place[]> => {
    const { accounts, calendars } = await getClient().calendar.overview()
    return calendars.map((c) => ({
      id: c.id,
      name: c.name,
      of: c.group || accounts.find((a) => a.id === c.account_id)?.name || '',
    }))
  },
}

/** The choice of which mailboxes or calendars AI agents reach: all of them, or only some. */
export function AgentReach({
  of,
  chosen,
  busy,
  onChange,
}: {
  of: keyof typeof load
  /** Null is all of them. An older core does not say, and cannot limit it. */
  chosen: string[] | null | undefined
  busy: boolean
  onChange: (chosen: string[] | null) => void
}) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [failed, setFailed] = useState(false)
  const texts = TEXTS[of]

  useEffect(() => {
    let alive = true
    load[of]().then(
      (list) => alive && setPlaces(list),
      () => alive && setFailed(true),
    )
    return () => {
      alive = false
    }
  }, [of])

  if (chosen === undefined) return null
  const picked = places?.filter((p) => chosen?.includes(p.id)).map((p) => p.id) ?? []
  const hint = chosen === null ? texts.all : places && picked.length === 0 ? texts.none : texts.some

  return (
    <Row
      id={`agents-${of}`}
      title={texts.title}
      hint={places?.length === 0 ? texts.empty : hint}
      stacked
    >
      <Segmented
        label={texts.title}
        value={chosen === null ? 'all' : 'some'}
        options={[
          { value: 'all', label: texts.every },
          { value: 'some', label: 'Only what I choose' },
        ]}
        onChange={(v) => {
          // Starts with all of them, so that nothing changes until you take one away.
          if (busy || !places || (v === 'all') === (chosen === null)) return
          onChange(v === 'all' ? null : places.map((p) => p.id))
        }}
      />
      {chosen !== null && places && places.length > 0 && (
        <div className="move-list" role="group" aria-label={texts.title}>
          {places.map((p) => (
            <label key={p.id}>
              <input
                type="checkbox"
                checked={picked.includes(p.id)}
                disabled={busy}
                onChange={(e) =>
                  onChange(
                    e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id),
                  )
                }
              />
              <b className="truncate">
                <bdi>{p.name}</bdi>
              </b>
              {p.of && p.of !== p.name && (
                <span className="truncate">
                  <bdi>{p.of}</bdi>
                </span>
              )}
            </label>
          ))}
        </div>
      )}
      {failed && <Problem text="Could not read this setting." />}
    </Row>
  )
}
