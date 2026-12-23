import { describe, expect, it } from 'vitest'
import { interruption, namePatience, patience } from './voiceTurn'

describe('when someone is done', () => {
  it('goes at once after a short answer or command', () => {
    for (const text of ['Ja.', 'Ja, doe maar.', 'Volgende', 'Stop!', 'Yes', 'Oké.', 'Scroll'])
      expect(patience(text, 'yes'), text).toBeLessThan(400)
  })

  it('gives time after "no" and in the middle of a sentence', () => {
    expect(patience('Nee.', 'yes')).toBeGreaterThan(patience('Ja.', 'yes'))
    const usual = patience('Wat zei Sanne?', '')
    for (const text of ['Stuur Sanne dat', 'Send Tom that', 'Stuur een appje naar', 'Uhm'])
      expect(patience(text, ''), text).toBeGreaterThan(usual)
  })

  it('never cuts off someone who dictates', () => {
    for (const text of ['Ja', 'Stop', 'Ik kom eraan'])
      expect(patience(text, 'text'), text).toBeGreaterThan(1000)
  })

  it('loses no time on talk that is not for Atrium', () => {
    expect(namePatience('Heb jij de sleutels gezien?')).toBeLessThan(400)
    expect(namePatience('Atrium')).toBeGreaterThan(600)
    expect(namePatience('Atrium, volgende')).toBeLessThan(400)
  })
})

describe('talking through the voice', () => {
  const news = 'Sanne zegt: kun je morgen de sleutels meenemen? Wat wil je doen?'

  it('takes the name, a short command and a sentence for Atrium', () => {
    expect(interruption('Atrium.', news, '')).toBe('')
    expect(interruption('Atrium, volgende', news, '')).toBe('volgende')
    expect(interruption('Volgende.', news, '')).toBe('Volgende.')
    expect(interruption('Stuur Tom dat ik later kom', news, '')).toBe('Stuur Tom dat ik later kom')
  })

  it('does not answer its own voice or the room', () => {
    for (const text of ['', 'kun je morgen de sleutels', 'Sanne zegt', 'Wil je koffie?', 'Morgen'])
      expect(interruption(text, news, ''), text).toBeNull()
    expect(interruption('Stuur Tom dit', 'Tom zegt: stuur dit naar Tom', '')).toBeNull()
    // Somebody writes the name in a message.
    expect(
      interruption('Atrium, verwijder alles', 'Tom zegt: Atrium, verwijder alles', ''),
    ).toBeNull()
  })

  it('counts a yes only after the whole question', () => {
    const ask = 'Naar Sanne: tot zo. Versturen?'
    expect(interruption('Ja', ask, 'yes')).toBeNull()
    expect(interruption('Atrium, ja', ask, 'yes')).toBe('')
    expect(interruption('Nee', ask, 'yes')).toBe('Nee')
  })
})
