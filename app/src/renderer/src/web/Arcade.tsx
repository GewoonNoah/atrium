const CX = 450
/** The eye of the visitor: every arch gets smaller towards this height. */
const EYE = 560
const DEPTH = 7

const opening = (scale: number, inset = 1): string => {
  const w = 410 * scale * inset
  const spring = EYE - 110 * scale
  const floor = EYE + 330 * scale
  return `M${CX - w} ${floor}V${spring}A${w} ${w} 0 0 1 ${CX + w} ${spring}V${floor}Z`
}

const arches = Array.from({ length: DEPTH }, (_, i) => 0.74 ** i)
const last = 0.74 ** (DEPTH - 1)

/** The arch of the logo, again and again, with light at the end: what you see next to signing in. */
export function Arcade() {
  return (
    <aside className="web-arcade">
      <svg viewBox="0 0 900 1000" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="arcade-reveal">
            <stop className="arcade-shade" offset="0" />
            <stop className="arcade-lit" offset="1" />
          </linearGradient>
          <linearGradient id="arcade-spill" x2="0" y2="1">
            <stop className="arcade-light" offset="0" stopOpacity="0.75" />
            <stop className="arcade-light" offset="1" stopOpacity="0" />
          </linearGradient>
          <radialGradient id="arcade-glow">
            <stop className="arcade-light" offset="0" stopOpacity="0.4" />
            <stop className="arcade-light" offset="1" stopOpacity="0" />
          </radialGradient>
        </defs>
        {arches.map((scale, i) => (
          <g key={scale}>
            <path d={opening(scale)} fill="url(#arcade-reveal)" />
            <path d={opening(scale, 0.93)} className={`arcade-wall-${i}`} />
          </g>
        ))}
        <g className="arcade-sun">
          <path
            d={`M${CX - 380 * last} ${EYE + 330 * last}H${CX + 380 * last}L${CX + 330} 1000H${CX - 210}Z`}
            fill="url(#arcade-spill)"
          />
          <circle cx={CX} cy={EYE - 20} r="260" fill="url(#arcade-glow)" />
        </g>
      </svg>
      <div className="web-arcade-text">
        <p>One calm inbox for all your chats.</p>
        <small>Encrypted all the way. The server in between cannot read along.</small>
      </div>
    </aside>
  )
}
