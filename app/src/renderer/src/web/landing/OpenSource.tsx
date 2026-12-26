import { BookOpen, GitPullRequest, Hammer } from 'lucide-react'
import { Mark } from './Mark'
import scene from './scene.ts?raw'
import { Stones } from './Stones'
import './open.css'

const outside = { target: '_blank', rel: 'noreferrer' } as const

/** Comments, strings, words of the language, numbers and calls: enough to colour the code. */
const TOKENS =
  /(\/\*[\s\S]*?\*\/|\/\/.*)|('[^'\n]*'|`[^`]*`)|\b(export|interface|type|readonly|const|function|return|for|let|if|else|of|new|number|string|boolean|void)\b|\b(\d[\d.]*)\b|(\w+)(?=\()/g
const KINDS = ['note', 'text', 'word', 'number', 'call']

const CODE = colour(scene.split('\n').slice(0, 200).join('\n'))

function colour(code: string) {
  const parts: { kind?: string; text: string }[] = []
  let end = 0
  for (const match of code.matchAll(TOKENS)) {
    if (match.index > end) parts.push({ text: code.slice(end, match.index) })
    const kind = KINDS[match.slice(1).findIndex((group) => group !== undefined)]
    parts.push({ kind, text: match[0] })
    end = match.index + match[0].length
  }
  parts.push({ text: code.slice(end) })
  return parts
}

const POINTS = [
  [BookOpen, 'Read it', 'All of the code is public, under the AGPL.'],
  [Hammer, 'Make it yours', 'Change it, build it yourself, or run the server on your own machine.'],
  [GitPullRequest, 'Build along', 'Report a bug, share an idea or send an improvement.'],
] as const

/** That everybody may read the code, with the code of this page's own arches in an arch. */
export function OpenSource({ repo }: { repo: string }) {
  return (
    <section className="land-open land-wide">
      <figure data-reveal>
        <div className="land-arch">
          <div className="land-code" aria-hidden="true" translate="no">
            <pre>
              {CODE.map(({ kind, text }, i) =>
                kind ? (
                  <span key={i} className={`code-${kind}`}>
                    {text}
                  </span>
                ) : (
                  text
                ),
              )}
            </pre>
          </div>
          <Stones repo={repo} />
        </div>
        <figcaption>
          Every stone with a name opens that part of the code. In the arch:{' '}
          <a href={`${repo}/blob/main/app/src/renderer/src/web/landing/scene.ts`} {...outside}>
            the code that draws the arches on this page
          </a>
          .
        </figcaption>
      </figure>
      <div className="land-copy">
        <h2>Open source, every stone of it.</h2>
        <p>You do not have to take our word for it. Look for yourself how Atrium is built.</p>
        <dl>
          {POINTS.map(([Icon, title, text]) => (
            <div key={title}>
              <i aria-hidden="true">
                <Icon size={22} />
              </i>
              <dt>{title}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <a className="land-btn solid" href={repo} {...outside}>
          <Mark of="github" />
          View on GitHub
        </a>
      </div>
    </section>
  )
}
