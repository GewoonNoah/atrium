import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { sources } from './list.mts'
import { jsxText, transform } from './transform.mts'
import de from '../src/renderer/src/locales/de.json'
import nl from '../src/renderer/src/locales/nl.json'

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

  it('joins lines like React does', () => {
    expect(jsxText('\n    One\n    two  \n  ')).toBe('One two')
    expect(jsxText(' a ')).toBe(' a ')
  })
})

describe.each([
  ['Dutch', nl],
  ['German', de],
])('the %s dictionary', (_, dictionary: Record<string, string>) => {
  const holes = (s: string): string[] => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort()
  it.each(Object.entries(dictionary))('%s keeps its values', (key, text) => {
    expect(text.trim()).not.toBe('')
    expect(holes(text)).toEqual(holes(key))
    expect(/^\s/.test(text)).toBe(/^\s/.test(key))
  })

  it('has every text the other one has', () => {
    expect(Object.keys(nl).filter((k) => !(k in dictionary))).toEqual([])
    expect(Object.keys(de).filter((k) => !(k in dictionary))).toEqual([])
  })
})

describe('the sources', () => {
  // Reads every source file, which takes longer than the default 5 seconds on a busy computer.
  it('every file can still be read after the step', { timeout: 30_000 }, () => {
    const known = new Set(Object.keys(nl))
    for (const file of sources()) {
      const code = readFileSync(file, 'utf8')
      const once = transform(code, file, (k) => known.has(k))
      if (once.changed) expect(once.code.length).toBeGreaterThan(code.length / 2)
    }
  })
})
