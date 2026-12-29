import { describe, expect, it } from 'vitest'
import { dayKey } from './agenda'
import { codeIn, detailsIn, factsIn, isIban } from './facts'

const NOW = new Date(2026, 5, 10, 9).getTime() // a Wednesday
const seen = (text: string) =>
  factsIn(text, NOW, NOW).map((f) => [f.type, text.slice(f.start, f.end)])

describe('factsIn', () => {
  it('finds what you can use', () => {
    expect(seen('Bel 06-5550 0142 of mail sanne@example.com')).toEqual([
      ['phone', '06-5550 0142'],
      ['email', 'sanne@example.com'],
    ])
    expect(seen('+31 6 5550 0142')).toEqual([['phone', '+31 6 5550 0142']])
    expect(seen('Naar NL91 ABNA 0417 1643 00 OK')).toEqual([['iban', 'NL91 ABNA 0417 1643 00']])
  })
  it('reads a moment from when it was said', () => {
    const [when] = factsIn('Zullen we morgen om 15:00 bellen?', NOW, NOW)
    expect(when).toMatchObject({ type: 'when', at: new Date(2026, 5, 11, 15).getTime() })
    expect(seen('See you Friday at 7 pm!')).toEqual([['when', 'Friday at 7 pm']])
    expect(factsIn('morgen om 15:00', NOW, NOW + 3 * 86_400_000)).toEqual([])
  })
  it('reads a day without a time', () => {
    const day = (text: string) =>
      factsIn(text, NOW, NOW).map((f) =>
        f.type === 'when' && f.day ? [text.slice(f.start, f.end), dayKey(f.at)] : [],
      )
    for (const [text, said, key] of [
      ['Zaterdag eten bij ons?', 'Zaterdag', '2026-06-13'],
      ['Kommst du am Freitag?', 'Freitag', '2026-06-12'],
      ['Kun je overmorgen?', 'overmorgen', '2026-06-12'],
      ['volgende week vrijdag dan', 'volgende week vrijdag', '2026-06-19'],
      ['Het feest is op 30 december.', '30 december', '2026-12-30'],
      ['We gaan vrijdag 3 juli weg', 'vrijdag 3 juli', '2026-07-03'],
      ['on July 4th, right?', 'July 4th', '2026-07-04'],
      ['Am 5. März 2027 geht es los', '5. März 2027', '2027-03-05'],
      ['Uiterlijk 24/12 graag', '24/12', '2026-12-24'],
      ['Leverdatum 2026-12-24', '2026-12-24', '2026-12-24'],
      ['per 01-09-2026 opgezegd', '01-09-2026', '2026-09-01'],
    ])
      expect(day(text!), text).toEqual([[said, key]])
  })
  it('reads until when', () => {
    expect(factsIn('vrijdag van 15:00 tot 16:30', NOW, NOW)).toMatchObject([
      { at: new Date(2026, 5, 12, 15).getTime(), until: new Date(2026, 5, 12, 16, 30).getTime() },
    ])
    expect(factsIn('Weg van 12 t/m 15 juli!', NOW, NOW)).toMatchObject([
      { day: true, at: new Date(2026, 6, 12).getTime(), until: new Date(2026, 6, 16).getTime() },
    ])
    expect(factsIn('2 july 2026 at 3 pm', NOW, NOW)).toMatchObject([
      { at: new Date(2026, 6, 2, 15).getTime(), dated: true },
    ])
    expect(factsIn('Ik ben er om 15:00', NOW, NOW)).toMatchObject([
      { at: new Date(2026, 5, 10, 15).getTime() },
    ])
  })
  it('leaves days alone that are nothing to plan', () => {
    for (const text of [
      'Morgen!',
      'Goedemorgen',
      'Goede morgen Sanne',
      'Vandaag niet',
      'Vorige vrijdag was leuk',
      'elke maandag',
      'Een 9/10',
      '24/7 open',
      'uitslag 24-12',
      '2 marathons',
      'op 3 mei was het nog koud',
      'Versie 1.12.2026.4',
    ])
      expect(seen(text), text).toEqual([])
  })
  it('leaves other numbers alone', () => {
    for (const text of ['Order 20261224001', '€ 1.234,56', 'v0123456789x'])
      expect(seen(text)).toEqual([])
    expect(isIban('NL92ABNA0417164300')).toBe(false)
  })
})

describe('an IP address', () => {
  it('is found, with the size of its network', () => {
    for (const [text, ip] of [
      ['De server is 192.168.178.100.', '192.168.178.100'],
      ['Whitelist 203.0.113.0/24, please', '203.0.113.0/24'],
      ['DNS: 1.1.1.1', '1.1.1.1'],
      ['(10.0.0.1:8080)', '10.0.0.1'],
    ])
      expect(seen(text!), text).toEqual([['ip', ip]])
  })
  it('is not a version, a chapter or a number that cannot be one', () => {
    for (const text of [
      'Version 1.12.20.4',
      'v10.2.0.1',
      'see 1.2.3.4',
      'Paragraaf 10.1.2.3',
      '300.1.1.1',
      '10.0.0.1/64',
      '10.20.30.40.50',
      '06.12.34.56',
      'build: 120.0.6099.109',
    ])
      expect(
        seen(text).filter(([type]) => type === 'ip'),
        text,
      ).toEqual([])
  })
})

describe('detailsIn', () => {
  it('gives every number once, ready to copy', () => {
    expect(
      detailsIn(
        'Betaal op NL91ABNA0417164300 (NL91 ABNA 0417 1643 00). Bel 06 5550 0142 of +31 6 5550 0142. ' +
          'Server 203.0.113.7, morgen om 15:00, sanne@example.com',
        NOW,
      ),
    ).toEqual(['NL91 ABNA 0417 1643 00', '06 5550 0142', '203.0.113.7'])
  })
})

describe('codeIn', () => {
  it('finds the one code of a sign-in message', () => {
    expect(codeIn('Your WhatsApp code: 123-456. Do not share it')).toBe('123456')
    expect(codeIn('G-481516 is your Google verification code.')).toBe('481516')
    expect(codeIn('Je inlogcode is 8842')).toBe('8842')
  })
  it('says nothing when it is not sure', () => {
    expect(codeIn('See you in 2026')).toBeNull()
    expect(codeIn('Use code 1234 or 5678')).toBeNull()
    expect(codeIn('The code is at https://example.com/123456')).toBeNull()
  })
})
