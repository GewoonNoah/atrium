import { describe, expect, it } from 'vitest'
import { mapUrl, parseLocation, placeUrl } from './location'

describe('parseLocation', () => {
  it.each([
    [
      'https://www.google.com/maps/place/Dam/@52.3731,4.8926,17z/data=!3d52.3731!4d4.8926',
      52.3731,
      4.8926,
    ],
    ['https://www.google.com/maps/@52.3731,4.8926,15z', 52.3731, 4.8926],
    ['https://maps.google.com/?q=52.37,4.89', 52.37, 4.89],
    ['https://maps.google.com/?q=52.37%2C4.89', 52.37, 4.89],
    ['https://maps.apple.com/?ll=52.37,4.89&z=10', 52.37, 4.89],
    ['https://www.google.com/maps/dir/?api=1&destination=-33.86,151.21', -33.86, 151.21],
    ['https://www.openstreetmap.org/?mlat=52.37&mlon=4.89#map=16/52.37/4.89', 52.37, 4.89],
    ['https://www.openstreetmap.org/#map=12/48.85/2.35', 48.85, 2.35],
    ['52.37, 4.90', 52.37, 4.9],
    ['  52.37 4.90 ', 52.37, 4.9],
    ['geo:52.37,4.90', 52.37, 4.9],
    ['-33.86;151.21', -33.86, 151.21],
  ])('%s', (input, lat, lng) => {
    expect(parseLocation(input)).toEqual({ lat, lng })
  })

  it.each([
    '',
    'hello',
    'https://example.com',
    '91.0, 4.5',
    '45.0, 181.0',
    '52, 4',
    'meet me at 52.37 and bring 4.89 cakes',
  ])('returns null for %j', (input) => {
    expect(parseLocation(input)).toBeNull()
  })

  it('skips a pattern with out-of-range numbers and tries the next one', () => {
    expect(parseLocation('https://x.test/?q=99.5,4.5#map=10/52.1/4.1')).toEqual({
      lat: 52.1,
      lng: 4.1,
    })
  })
})

describe('mapUrl', () => {
  it('points at OpenStreetMap, and round-trips through parseLocation', () => {
    const place = { lat: 52.3731, lng: 4.8926 }
    expect(mapUrl(place)).toBe(
      'https://www.openstreetmap.org/?mlat=52.3731&mlon=4.8926#map=16/52.3731/4.8926',
    )
    expect(parseLocation(mapUrl(place))).toEqual(place)
  })
})

describe('placeUrl', () => {
  it('looks up a place on the map of the device', () => {
    expect(placeUrl('Kerkstraat 12,\nUtrecht', true)).toBe(
      'https://maps.apple.com/?q=Kerkstraat%2012%2C%20Utrecht',
    )
    expect(placeUrl('Zoomstraat 1', false)).toBe(
      'https://www.openstreetmap.org/search?query=Zoomstraat%201',
    )
  })

  it.each(['', 'Online', 'Microsoft Teams-vergadering', 'Zoom', 'https://meet.example.com/x'])(
    'knows that %j is not on a map',
    (place) => expect(placeUrl(place, true)).toBeNull(),
  )
})
