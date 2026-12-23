import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { transform } from './transform.mts'

/** Swaps the English texts of the interface for lookups in the dictionaries. See transform.mts. */
export function i18n(): Plugin {
  let source = ''
  let keys = new Set<string>()
  return {
    name: 'atrium-i18n',
    enforce: 'pre',
    // Not import.meta.dirname: electron-vite bundles its config into another folder.
    configResolved(config) {
      source = resolve(config.root, 'src').replaceAll('\\', '/')
    },
    buildStart() {
      // Every dictionary has the same texts, but one that is being written may have more or fewer.
      const folder = resolve(source, 'locales')
      const files = readdirSync(folder).map((name) => resolve(folder, name))
      keys = new Set(
        files.flatMap((file) => Object.keys(JSON.parse(readFileSync(file, 'utf8')) as object)),
      )
      for (const file of files) this.addWatchFile(file)
    },
    transform(code, id) {
      const file = (id.split('?')[0] ?? id).replaceAll('\\', '/')
      if (!file.startsWith(source) || !/\.tsx?$/.test(file) || file.endsWith('/lib/i18n.ts'))
        return null
      const result = transform(code, file, (k) => keys.has(k))
      return result.changed ? { code: result.code, map: null } : null
    },
  }
}
