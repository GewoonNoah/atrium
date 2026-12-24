import { useLayoutEffect, useRef } from 'react'

/** Since when the page itself shows it (vite.browser.config.mts), so that the app goes on from there. */
const since =
  typeof document === 'undefined'
    ? null
    : document.querySelector('.page-start .load-line')?.getAnimations()[0]?.startTime

/**
 * The logo while Atrium starts: the arch draws itself, folds into the speech bubble and leaves
 * again. The shapes are those of atrium.svg; a line that runs through each of them uncovers it.
 */
export function LogoLoading({ size = 72 }: { size?: number }) {
  const svg = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    if (since == null) return
    for (const a of svg.current?.getAnimations({ subtree: true }) ?? []) a.startTime = since
  }, [])
  return (
    <svg
      ref={svg}
      className="logo-loading"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="load-sky" x2=".55" y2="1">
          <stop stopColor="#2bb5a5" />
          <stop offset=".48" stopColor="#058479" />
          <stop offset="1" stopColor="#043f3d" />
        </linearGradient>
        <radialGradient id="load-glow" cx="1" cy=".9" r=".8">
          <stop stopColor="#0b9d8e" />
          <stop offset="1" stopColor="#058479" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="load-light" x2="0" y2="1">
          <stop stopColor="white" stopOpacity=".45" />
          <stop offset=".55" stopColor="white" stopOpacity="0" />
          <stop offset="1" stopColor="#02292a" stopOpacity=".4" />
        </linearGradient>
        <linearGradient id="load-ribbon" x1="0" y1="1" x2=".86" y2=".12">
          <stop stopColor="#e6fff7" />
          <stop offset=".48" stopColor="#7cf0d8" />
          <stop offset="1" stopColor="#0b6a62" />
        </linearGradient>
        <mask id="load-arch" maskUnits="userSpaceOnUse" width="64" height="64">
          <path className="load-line arch" pathLength="1" d="M18 50V30A14 14 0 0 1 46 30V37" />
        </mask>
        <mask id="load-bubble" maskUnits="userSpaceOnUse" width="64" height="64">
          <path className="load-line bubble" pathLength="1" d="M46 29V35Q46 43 38 43H32V56" />
        </mask>
      </defs>
      <rect className="load-ring" width="64" height="64" rx="16" />
      <rect width="64" height="64" rx="16" fill="url(#load-sky)" />
      <rect width="64" height="64" rx="16" fill="url(#load-glow)" />
      <rect x=".5" y=".5" width="63" height="63" rx="15.5" fill="none" stroke="url(#load-light)" />
      <g mask="url(#load-bubble)">
        <path
          fill="url(#load-ribbon)"
          d="M40 30H52V35C52 43 46 48 38 48H35L30 53Q28 54.6 28 52V38H36Q40 38 40 34Z"
        />
      </g>
      <g mask="url(#load-arch)">
        <path
          fill="white"
          d="M12 46V30A20 20 0 0 1 52 30V36L40 30A8 8 0 0 0 24 30V38L14 47Q12 48.8 12 46Z"
        />
      </g>
    </svg>
  )
}
