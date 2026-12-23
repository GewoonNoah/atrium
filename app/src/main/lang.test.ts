import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import de from '../renderer/src/locales/de.json'
import nl from '../renderer/src/locales/nl.json'
import { mt, onLanguage, setLanguage } from './lang'

vi.mock('electron', () => ({ app: { getLocale: () => 'en-US' } }))

describe('the texts of the main process', () => {
  it('follow the language of the window', () => {
    const changed = vi.fn()
    onLanguage(changed)
    expect(mt('Open Atrium')).toBe('Open Atrium')
    setLanguage('nl')
    expect(mt('Open Atrium')).toBe('Atrium openen')
    expect(mt('Send all Atrium traffic through the proxy {0}.', 'a:1')).toContain('proxy a:1')
    setLanguage('nl')
    expect(changed).toHaveBeenCalledTimes(1)
    setLanguage('de')
    expect(mt('Open Atrium')).toBe('Atrium öffnen')
    expect(changed).toHaveBeenCalledTimes(2)
    setLanguage('en')
    expect(mt('Open Atrium')).toBe('Open Atrium')
  })

  it('all have a translation', () => {
    for (const file of readdirSync(__dirname).filter((f) => /(?<!\.test)\.ts$/.test(f))) {
      const code = readFileSync(join(__dirname, file), 'utf8')
      for (const [, key] of code.matchAll(/\bmt\(\s*'([^']+)'/g)) {
        expect(nl).toHaveProperty([key!])
        expect(de).toHaveProperty([key!])
      }
    }
  })
})
