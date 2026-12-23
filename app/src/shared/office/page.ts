import { parseCsv, sheetToHtml, tableHtml } from './sheet'
import { wordToHtml } from './word'
import { escapeHtml } from './xml'
import type { Zip } from './zip'

const TEXT_MAX = 5 * 1024 * 1024

function readText(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1252').decode(data) // csv from an older Excel
  }
}

/** Runs nothing and loads nothing: the page has no scripts, and the policy forbids them too. */
const POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'"
const STYLE = `
:root { color-scheme: light dark; --line: light-dark(#d9dce1, #3a3d42); --soft: light-dark(#f3f4f6, #26282c); }
body { margin: 0; background: light-dark(#fff, #1b1c1f); color: light-dark(#1b1c1f, #e6e7ea);
  font: 15px/1.6 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif; overflow-wrap: anywhere; }
article { max-width: 760px; margin: 0 auto; padding: 48px 32px 96px; }
p { margin: 0 0 8px; white-space: pre-wrap; tab-size: 6; }
h1, h2, h3, h4, h5, h6 { margin: 24px 0 8px; line-height: 1.3; }
.li { display: flex; gap: 10px; margin-block: 0 4px; } .li > :first-child { min-width: 16px; text-align: right; }
img { max-width: 100%; height: auto; } a { color: light-dark(#0b57d0, #8ab4f8); }
hr { border: 0; border-top: 1px dashed var(--line); margin: 32px 0; }
table { border-collapse: collapse; } td, th { border: 1px solid var(--line); padding: 4px 8px; vertical-align: top; }
article table { margin: 12px 0; } td p:last-child { margin: 0; }
section { padding: 0 16px 32px; } section h2 { font-size: 16px; } .more { text-align: center; }
nav { position: sticky; top: 0; z-index: 2; display: flex; gap: 4px; overflow-x: auto; padding: 8px 16px;
  background: var(--soft); border-bottom: 1px solid var(--line); }
nav a { padding: 4px 10px; border-radius: 6px; color: inherit; text-decoration: none; white-space: nowrap; }
nav a:hover { background: var(--line); }
section { scroll-margin-top: 48px; } .grid { overflow-x: auto; font-size: 13px; line-height: 1.4; }
.grid th { background: var(--soft); font-weight: 500; opacity: .8; } .grid td { max-width: 420px; }
.n { text-align: right; font-variant-numeric: tabular-nums; }
pre { margin: 0; padding: 24px 32px; font: 13px/1.55 'Cascadia Mono', Consolas, monospace; white-space: pre-wrap; tab-size: 4; }`

export type Kind = 'word' | 'sheet' | 'csv' | 'text'

/** What Atrium can show itself, by the name of the file. */
export function kindOf(name: string): Kind | null {
  const ext = /\.([a-z\d]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
  if (/^(docx|docm|dotx)$/.test(ext)) return 'word'
  if (/^(xlsx|xlsm)$/.test(ext)) return 'sheet'
  if (/^(csv|tsv)$/.test(ext)) return 'csv'
  return /^(txt|md|log|json|xml|ya?ml|ini|sql|js|ts|tsx|css|py|go|sh|ps1|srt|vtt)$/.test(ext)
    ? 'text'
    : null
}

/** `open` unpacks a Word or Excel file. */
export function documentPage(
  kind: Kind,
  data: Uint8Array,
  title: string,
  locale: string,
  open: (data: Uint8Array) => Zip,
): string {
  let body: string
  if (kind === 'word') body = wordToHtml(open(data))
  else if (kind === 'sheet') body = sheetToHtml(open(data), locale)
  else {
    const text = readText(data.subarray(0, TEXT_MAX))
    if (kind === 'csv') {
      const { rows, more } = parseCsv(text)
      body = `<section>${tableHtml(rows, more || data.length > TEXT_MAX)}</section>`
    } else body = `<pre>${escapeHtml(text)}</pre>`
  }
  return `<!doctype html><html lang="${escapeHtml(locale)}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>${escapeHtml(title)}</title><style>${STYLE}</style><body>${body}</body></html>`
}
