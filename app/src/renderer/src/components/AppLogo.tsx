import { useMemo } from 'react'
import { appIconSvg, ICON_STYLES, iconHex, svgUrl } from '@/lib/appIcon'
import { useStore } from '@/store'

/** The logo in the colours that somebody chose for the icon of the app. */
export function AppLogo({ size = 32 }: { size?: number }) {
  const hex = useStore((s) => iconHex(s.prefs.iconColor, s.prefs.accent))
  const chosen = useStore((s) => s.prefs.iconStyle)
  const src = useMemo(
    () => svgUrl(appIconSvg(hex, ICON_STYLES.find((style) => style === chosen) ?? 'color')),
    [hex, chosen],
  )
  return <img src={src} width={size} height={size} alt="" aria-hidden="true" />
}
