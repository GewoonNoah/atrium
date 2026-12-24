import { Fragment, useState } from 'react'
import changelog from '@/changelog.json'
import { REPO_URL } from '@/lib/app'
import { releaseDate } from '@/lib/time'
import { FoldRow, Group, Row } from './kit'

/** Someone on GitHub, or only a name when their GitHub account is not known. */
type Person = { login: string; name?: never } | { name: string; login?: never }

interface Version {
  version: string
  /** The day of its last change, such as 2026-12-22. */
  date: string
  items: { kind: string; text: string; pr?: number; by?: Person }[]
  /** Everyone who helped, also with work behind the scenes. */
  people: Person[]
}

/**
 * Written when a release is built (scripts/changelog.mjs) and packed with the app, so it works
 * offline and asks nobody. A copy that is built by hand has none. The lines are in English: they
 * are the titles of the changes.
 */
const VERSIONS = changelog as Version[]
/** How many older versions are on one page of the list. */
const PAGE = 10
const KINDS: Record<string, string> = { new: 'New', fixed: 'Fixed', faster: 'Faster' }

export function WhatsNew() {
  const [all, setAll] = useState(false)
  const [start, setStart] = useState(0)
  const [latest, ...older] = VERSIONS
  const shown = older.slice(start, start + PAGE)
  return (
    <Group>
      <Row
        id="whats-new"
        title="What’s new"
        hint={!latest && 'Every version and what changed in it is on GitHub.'}
        stacked
      >
        {latest && (
          <section className="changes" aria-label={`Version ${latest.version}`}>
            <h4>
              {latest.version} <span className="fine">{releaseDate(latest.date)}</span>
            </h4>
            <Changes version={latest} />
          </section>
        )}
        <div className="update-actions">
          {older.length > 0 && (
            <button
              type="button"
              className="btn"
              aria-expanded={all}
              onClick={() => {
                setAll((a) => !a)
                setStart(0)
              }}
            >
              {all ? 'Show less' : `Show all ${VERSIONS.length} versions`}
            </button>
          )}
          <a className="btn" href={`${REPO_URL}/releases`} target="_blank" rel="noreferrer">
            All versions on GitHub
          </a>
        </div>
      </Row>
      {all &&
        shown.map((v) => (
          <FoldRow key={v.version} title={v.version} hint={releaseDate(v.date)}>
            <div className="changes">
              <Changes version={v} />
            </div>
          </FoldRow>
        ))}
      {all && older.length > PAGE && (
        <div className="srow srow-foot">
          <button
            type="button"
            className="btn"
            disabled={start === 0}
            onClick={() => setStart(start - PAGE)}
          >
            Previous
          </button>
          <button
            type="button"
            className="btn"
            disabled={start + PAGE >= older.length}
            onClick={() => setStart(start + PAGE)}
          >
            Next
          </button>
          {/* The newest version, above the list, is number 1. */}
          <span className="fine" role="status">
            {`${`${start + 2}–${start + 1 + shown.length}`} of ${VERSIONS.length}`}
          </span>
        </div>
      )}
    </Group>
  )
}

function Changes({ version: { items, people } }: { version: Version }) {
  return (
    <>
      {items.length === 0 && <p className="fine">Only work behind the scenes.</p>}
      {Object.entries(KINDS).map(([kind, title]) => {
        const lines = items.filter((i) => i.kind === kind)
        if (lines.length === 0) return null
        return (
          <div key={kind}>
            <b>{title}</b>
            <ul>
              {lines.map((line) => (
                <li key={line.pr ?? line.text}>
                  {line.text}{' '}
                  <span className="changes-by">
                    {line.pr && (
                      <a href={`${REPO_URL}/pull/${line.pr}`} target="_blank" rel="noreferrer">
                        #{line.pr}
                      </a>
                    )}{' '}
                    {line.by && <PersonName person={line.by} />}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      })}
      {people.length > 0 && (
        <p className="changes-thanks">
          <span>Thanks to</span>{' '}
          {people.map((person, i) => (
            <Fragment key={person.login ?? person.name}>
              {i > 0 && ', '}
              <PersonName person={person} />
            </Fragment>
          ))}
        </p>
      )}
    </>
  )
}

function PersonName({ person }: { person: Person }) {
  if (!person.login) return <span translate="no">{person.name}</span>
  return (
    <a href={`https://github.com/${person.login}`} target="_blank" rel="noreferrer" translate="no">
      @{person.login}
    </a>
  )
}
