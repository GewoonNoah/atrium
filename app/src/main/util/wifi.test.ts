import { describe, expect, it } from 'vitest'
import { placeIn, wifiPoints } from './wifi'

describe('wifiPoints', () => {
  it('reads the list of NetworkManager, the strongest first', () => {
    expect(
      wifiPoints(
        [
          'AC\\:22\\:05\\:00\\:00\\:01:40:Neighbours',
          'AC\\:22\\:05\\:00\\:00\\:02:80:With \\: in it',
          'AC\\:22\\:05\\:00\\:00\\:03:60:',
          '',
        ].join('\n'),
      ),
    ).toEqual([
      { macAddress: 'ac:22:05:00:00:02', signalStrength: -60 },
      { macAddress: 'ac:22:05:00:00:03', signalStrength: -70 },
      { macAddress: 'ac:22:05:00:00:01', signalStrength: -80 },
    ])
  })

  it('leaves out who does not want it, hotspots of phones and anything else', () => {
    expect(
      wifiPoints(
        [
          'AC\\:22\\:05\\:00\\:00\\:01:40:Home_nomap',
          'AE\\:22\\:05\\:00\\:00\\:02:80:Phone',
          'Error: NetworkManager is not running.',
        ].join('\n'),
      ),
    ).toEqual([])
  })
})

describe('placeIn', () => {
  it('takes a place that is good enough', () => {
    expect(placeIn('{"location":{"lat":52.1,"lng":5.2},"accuracy":40}')).toEqual({
      lat: 52.1,
      lng: 5.2,
      accuracy: 40,
    })
  })

  it.each([
    '{"location":{"lat":52.1,"lng":5.2},"accuracy":25000}',
    '{"location":{"lat":52.1,"lng":5.2},"accuracy":40,"fallback":"ipf"}',
    '{"location":{"lat":152.1,"lng":5.2},"accuracy":40}',
    '{"location":{"lat":52.1,"lng":5.2}}',
    '{"error":{"code":404}}',
    '[]',
    'null',
    '<html>',
  ])('does not take %s', (body) => expect(placeIn(body)).toBeNull())
})
