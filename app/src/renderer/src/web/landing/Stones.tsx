import type { CSSProperties } from 'react'

const outside = { target: '_blank', rel: 'noreferrer' } as const

/** The size of the drawing: an arch of 84 thick around an opening of 392 wide. */
const OUT = 280
const IN = 196
const FOOT = 760
const BLOCKS = 5
const WEDGES = 11
const JOINT = 2

/** Real folders of the code, from the ground up. */
const LEFT = ['app', 'core', 'docs', 'deploy', 'scripts']
const RIGHT = ['bridges', 'mail', 'vault', 'voice', 'sync']

const at = (radius: number, degrees: number) => {
  const a = (degrees * Math.PI) / 180
  return `${(OUT - radius * Math.cos(a)).toFixed(1)} ${(OUT - radius * Math.sin(a)).toFixed(1)}`
}

function wedge(i: number) {
  const step = 180 / WEDGES
  const key = i === (WEDGES - 1) / 2
  const [from, to] = [i * step + 0.4, (i + 1) * step - 0.4]
  // The stone in the middle is the one that holds the others.
  const [out, inside] = key ? [OUT + 14, IN - 14] : [OUT, IN]
  return `M${at(inside, from)}L${at(out, from)}A${out} ${out} 0 0 1 ${at(out, to)}L${at(inside, to)}A${inside} ${inside} 0 0 0 ${at(inside, from)}Z`
}

/** Where a stone comes from, and when: the lowest first, the keystone last. */
const fall = (x: number, y: number, i: number) =>
  ({ '--x': `${x}px`, '--y': `${y}px`, '--i': i }) as CSSProperties

/** An arch that is built stone by stone. The stones of the pillars open their part of the code. */
export function Stones({ repo }: { repo: string }) {
  const tall = (FOOT - OUT) / BLOCKS
  const pillar = (names: string[], right: boolean) =>
    names.map((name, i) => {
      const x = right ? OUT + IN : 0
      const y = FOOT - (i + 1) * tall
      return (
        <a
          key={name}
          href={`${repo}/tree/main/${right ? 'core/internal/' : ''}${name}`}
          aria-label={`The code in ${name}, on GitHub`}
          style={fall(right ? 70 : -70, -30, i)}
          {...outside}
        >
          <rect
            className={`s${(right ? 12 : 0) + (i % 3)}`}
            x={x}
            y={y + JOINT}
            width={OUT - IN}
            height={tall - JOINT * 2}
            rx="3"
          />
          <text x={x + (OUT - IN) / 2} y={y + tall / 2 + 6}>
            {name}
          </text>
        </a>
      )
    })
  return (
    <svg className="land-stones" viewBox={`0 0 ${OUT * 2} ${FOOT}`}>
      {pillar(LEFT, false)}
      {pillar(RIGHT, true)}
      {Array.from({ length: WEDGES }, (_, i) => {
        const angle = ((i + 0.5) / WEDGES) * Math.PI
        const side = Math.min(i, WEDGES - 1 - i)
        return (
          <path
            key={i}
            className={`w${i}`}
            d={wedge(i)}
            style={fall(-90 * Math.cos(angle), -90 * Math.sin(angle), BLOCKS + side)}
          />
        )
      })}
    </svg>
  )
}
