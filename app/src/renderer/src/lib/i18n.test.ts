import { afterEach, describe, expect, it, vi } from 'vitest'

async function start(stored: object, computer = 'en-US') {
  vi.resetModules()
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored) })
  vi.stubGlobal('navigator', { language: computer })
  const i18n = await import('./i18n')
  await i18n.loadLanguage()
  return i18n
}

afterEach(() => vi.unstubAllGlobals())

describe('the language', () => {
  it.each([
    ['English on a Dutch computer, without a choice', {}, 'nl-NL', 'en', 'Save'],
    ['the choice', { uiLanguage: 'de', defaultsVersion: 4 }, 'nl-NL', 'de', 'Speichern'],
    [
      'the computer when asked',
      { uiLanguage: 'system', defaultsVersion: 4 },
      'fr-CA',
      'fr',
      'Enregistrer',
    ],
    [
      'English for a language it lacks',
      { uiLanguage: 'system', defaultsVersion: 4 },
      'ja',
      'en',
      'Save',
    ],
    [
      'English after the old default',
      { uiLanguage: 'system', defaultsVersion: 3 },
      'nl-NL',
      'en',
      'Save',
    ],
    ['a choice made before', { uiLanguage: 'nl', defaultsVersion: 3 }, 'en-US', 'nl', 'Opslaan'],
    ['English for a damaged choice', { uiLanguage: 'toString' }, 'nl-NL', 'en', 'Save'],
  ])('is %s', async (_, stored, computer, language, save) => {
    const { t, uiLanguage } = await start(stored, computer)
    expect(uiLanguage).toBe(language)
    expect(t('Save')).toBe(save)
  })
})

describe('texts from the core', () => {
  it('translates what the core wrote and leaves the words of a person alone', async () => {
    const { tcore, td } = await start({ uiLanguage: 'nl' })
    expect(tcore('Voice message')).toBe('Spraakbericht')
    expect(tcore('View-once message')).toBe('Eenmalig bericht')
    expect(tcore('Search')).toBe('Search')
    expect(td('Noor sent message history to Kai (12 messages), starting 3 May.')).toBe(
      'Noor deelde 12 eerdere berichten met Kai, vanaf 3 May.',
    )
  })
})
