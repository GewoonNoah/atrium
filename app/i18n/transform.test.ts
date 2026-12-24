import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { dictionaries, sources } from './list.mts'
import { jsxText, transform } from './transform.mts'
import { languages } from '../src/shared/languages'

const run = (code: string, ...keys: string[]): string =>
  transform(code, 'x.tsx', (k) => keys.includes(k)).code.replace(/^import .*\n/, '')

describe('transform', () => {
  it('replaces text, attributes and templates', () => {
    expect(run('<p>Close it</p>', 'Close it')).toBe('<p>{__t("Close it")}</p>')
    expect(run('<b title="Close" />', 'Close')).toBe('<b title={__t("Close")} />')
    expect(run('say(`Archived ${c.title}`)', 'Archived {0}')).toBe(
      'say(__t("Archived {0}", c.title))',
    )
  })

  it('takes text and values that stand together as one sentence', () => {
    expect(run('<h1>Connect {name} now</h1>', 'Connect {0} now')).toBe(
      '<h1>{__tx("Connect {0} now", name)}</h1>',
    )
    expect(run("<h1>\n  Connect{' '}\n  {name}\n</h1>", 'Connect {0}')).toBe(
      '<h1>{__tx("Connect {0}", name)}</h1>',
    )
  })

  it('keeps the space between a text and an element', () => {
    expect(run('<p><b>x</b> connected</p>', 'connected')).toBe(
      '<p><b>x</b>{" "}{__t("connected")}</p>',
    )
  })

  it('translates inside a value as well', () => {
    expect(run('<p>{busy ? "Saving…" : "Save"}</p>', 'Saving…', 'Save')).toBe(
      '<p>{busy ? __t("Saving…") : __t("Save")}</p>',
    )
    expect(
      run('f(`${n} ${n === 1 ? "chat" : "chats"} left`)', '{0} {1} left', 'chat', 'chats'),
    ).toBe('f(__t("{0} {1} left", n, n === 1 ? __t("chat") : __t("chats")))')
  })

  it.each([
    'import a from "Save"',
    'type A = "Save"',
    'if (a === "Save") b()',
    'switch (a) { case "Save": b() }',
    '<b className="Save" />',
    '<b className={`x ${a ? "Save" : ""}`} />',
    '<b data-x="Save" />',
    'const a = { type: "Save", "Save": 1 }',
    'x["Save"]',
    'localStorage.getItem("Save")',
    'a.includes("Save")',
  ])('leaves data alone: %s', (code) => expect(run(code, 'Save')).toBe(code))

  it('leaves one lower-case word alone unless it is part of a sentence', () => {
    expect(run('open("chat")', 'chat')).toBe('open("chat")')
    expect(run('<b className={a ? "chat" : ""} />', 'chat')).toBe(
      '<b className={a ? "chat" : ""} />',
    )
  })

  it.each([
    '<p>{ok ? item(() => setView(on ? "inbox" : "files")) : null}</p>',
    '<p>{ok ? <b onClick={() => answer(id, "files")} /> : null}</p>',
    '<p>{ok ? <Hint action="files" /> : null}</p>',
    '<p>{ok ? find("files") : null}</p>',
  ])('leaves a value alone that is for the code: %s', (code) =>
    expect(run(code, 'files')).toBe(code),
  )

  it('joins lines like React does', () => {
    expect(jsxText('\n    One\n    two  \n  ')).toBe('One two')
    expect(jsxText(' a ')).toBe(' a ')
  })
})

describe('the dictionaries', () => {
  const nl = dictionaries.nl ?? {}

  it('are there for every language, with the same texts', () => {
    expect(Object.keys(dictionaries).sort()).toEqual(languages.filter((l) => l !== 'en').sort())
    for (const [language, texts] of Object.entries(dictionaries))
      expect({ language, keys: Object.keys(texts).sort() }).toEqual({
        language,
        keys: Object.keys(nl).sort(),
      })
  })

  const holes = (s: string): string[] => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort()
  it.each(Object.entries(dictionaries))('%s keeps the values in every text', (_, texts) => {
    for (const [key, text] of Object.entries(texts)) {
      expect(text.trim(), key).not.toBe('')
      expect(holes(text), key).toEqual(holes(key))
      expect(/^\s/.test(text), key).toBe(/^\s/.test(key))
    }
  })
})

describe('the sources', () => {
  // Reads every source file, which takes longer than the default 5 seconds on a busy computer.
  it('every file can still be read after the step', { timeout: 30_000 }, () => {
    const known = new Set(Object.values(dictionaries).flatMap((d) => Object.keys(d)))
    for (const file of sources()) {
      const code = readFileSync(file, 'utf8')
      const once = transform(code, file, (k) => known.has(k))
      if (once.changed) expect(once.code.length).toBeGreaterThan(code.length / 2)
    }
  })
})
