// Lists what has no translation yet, for each language and in the code: npm run i18n
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { transform } from './transform.mts'

const root = resolve(import.meta.dirname, '../src/renderer/src')
export const dictionaries = Object.fromEntries(
  readdirSync(join(root, 'locales')).map((name) => [
    name.replace('.json', ''),
    JSON.parse(readFileSync(join(root, 'locales', name), 'utf8')) as Record<string, string>,
  ]),
)

export function sources(dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\.|fixtures|i18n\.ts/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  )
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const all = new Set(Object.values(dictionaries).flatMap((d) => Object.keys(d)))
  for (const [language, texts] of Object.entries(dictionaries)) {
    const missing = [...all].filter((k) => !(k in texts))
    if (missing.length > 0) console.log(`\n# Not in ${language}.json\n${missing.join('\n')}`)
  }
  for (const file of sources()) {
    const { found } = transform(readFileSync(file, 'utf8'), file, () => false)
    const missing = [...found].filter((k) => !all.has(k))
    if (missing.length > 0) console.log(`\n# ${file.slice(root.length + 1)}\n${missing.join('\n')}`)
  }
}
