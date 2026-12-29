import { isMac } from '@/lib/keys'
import { placeUrl } from '@/lib/location'
import { isAppleTouch } from '@/web/installed'

/** Where something is, with a link to the map when it is somewhere to go to. */
export function PlaceLink({ place }: { place: string }) {
  const map = placeUrl(place, isMac || isAppleTouch())
  if (!map) return <bdi>{place}</bdi>
  return (
    <a href={map} target="_blank" rel="noreferrer noopener" title="Show on the map">
      <bdi>{place}</bdi>
    </a>
  )
}
