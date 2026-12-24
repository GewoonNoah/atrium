import ts from 'typescript'

/**
 * The texts of the interface are written in English, in the code. For another language this step
 * replaces each text that the dictionary knows by a lookup, while the app is built. The code stays
 * readable, and a text without a translation is simply shown in English.
 *
 *   <p>Hello {name}</p>        becomes  <p>{__tx("Hello {0}", name)}</p>
 *   title="Close"              becomes  title={__t("Close")}
 *   `Archived ${title}`        becomes  __t("Archived {0}", title)
 */
export interface Result {
  code: string
  /** Every text that was found, translated or not. */
  found: Set<string>
  changed: boolean
}

/** Attributes and properties whose value is never a text for people. */
const DATA_NAMES = new Set(
  (
    'className class id key type kind role name href src rel target method style as mode side align ' +
    'icon color network state status tab view section autoComplete inputMode variant tone event ' +
    'code words keys combo behavior position loading preload accept htmlFor list pattern lang dir'
  ).split(' '),
)
/** Calls that take data, not text. */
const DATA_CALLS =
  /(^|\.)(includes|startsWith|endsWith|indexOf|test|match|matches|closest|querySelector(All)?|getElementById|getItem|setItem|removeItem|(add|remove)EventListener|getAttribute|setAttribute|get|set|post|put|patch|del|request|raw|join|split|replace|localeCompare|invoke|on|send|createElement|getPropertyValue|setProperty|toBlob|matchMedia|String|Number|Set|Map|RegExp|URL)$/
const COMPARE = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.InKeyword,
])

/** White space in JSX: lines are trimmed and joined with one space, as React does. */
export function jsxText(raw: string): string {
  const lines = raw.split(/\r\n|\n|\r/)
  let last = 0
  lines.forEach((l, i) => {
    if (/[^ \t]/.test(l)) last = i
  })
  let out = ''
  lines.forEach((line, i) => {
    let l = line.replace(/\t/g, ' ')
    if (i > 0) l = l.replace(/^ +/, '')
    if (i < lines.length - 1) l = l.replace(/ +$/, '')
    if (l) out += l + (i !== last ? ' ' : '')
  })
  return out
}

const hasLetters = (s: string): boolean => /\p{L}{2}/u.test(s.replace(/\{\d+\}/g, ''))
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}
const decode = (s: string): string => s.replace(/&(\w+);/g, (m, n: string) => ENTITIES[n] ?? m)

function containsJsx(node: ts.Node): boolean {
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node))
    return true
  return !!ts.forEachChild(node, (c) => containsJsx(c) || undefined)
}

export function transform(code: string, file: string, known: (key: string) => boolean): Result {
  const tsx = file.endsWith('x')
  const source = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    tsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const found = new Set<string>()
  let changed = false
  type Edit = { from: number; to: number; text: string }

  /** The code of a node with the replacements inside it done. */
  const print = (from: number, to: number, nodes: readonly ts.Node[]): string => {
    const edits: Edit[] = []
    for (const n of nodes) visit(n, edits)
    edits.sort((a, b) => a.from - b.from)
    let out = ''
    let at = from
    for (const e of edits) {
      out += code.slice(at, e.from) + e.text
      at = e.to
    }
    return out + code.slice(at, to)
  }
  const printNode = (n: ts.Node): string => print(n.getStart(source), n.end, [n])

  const use = (key: string): boolean => {
    found.add(key)
    if (!known(key)) return false
    changed = true
    return true
  }

  function isData(node: ts.Expression): boolean {
    let child: ts.Node = node
    let parent: ts.Node = node.parent
    while (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isTemplateSpan(parent) ||
      ts.isTemplateExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== child) ||
      (ts.isBinaryExpression(parent) && !COMPARE.has(parent.operatorToken.kind))
    ) {
      child = parent
      parent = parent.parent
    }
    if (ts.isBinaryExpression(parent) || ts.isCaseClause(parent)) return true
    if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true
    if (ts.isLiteralTypeNode(parent) || ts.isElementAccessExpression(parent)) return true
    if (ts.isExternalModuleReference(parent) || ts.isEnumMember(parent)) return true
    if (ts.isPropertyAssignment(parent)) {
      return parent.name === child || DATA_NAMES.has(parent.name.getText(source))
    }
    if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) parent = parent.parent
    if (ts.isJsxAttribute(parent)) {
      const name = parent.name.getText(source)
      return DATA_NAMES.has(name) || name.startsWith('data-')
    }
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
      return parent.expression !== child && DATA_CALLS.test(parent.expression.getText(source))
    }
    if (ts.isTaggedTemplateExpression(parent)) return true
    return false
  }

  /** One lower-case word is only a text when it is part of a sentence: `${n === 1 ? 'chat' : 'chats'}`. */
  function lonelyWord(text: string, node: ts.Node): boolean {
    if (/[\s….!?A-Z]/.test(text) || text === 'en-GB') return false
    let n: ts.Node = node.parent
    let conditional = false
    while (n && !ts.isStatement(n)) {
      // What goes into a call, a handler or a property is a value for the code: `setView('files')`.
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) return true
      if (ts.isFunctionLike(n) || ts.isJsxAttribute(n)) return true
      if (ts.isConditionalExpression(n)) conditional = true
      if (
        conditional &&
        (ts.isTemplateSpan(n) || (ts.isJsxExpression(n) && !ts.isJsxAttribute(n.parent)))
      )
        return false
      n = n.parent
    }
    return true
  }

  function visit(node: ts.Node, edits: Edit[]): void {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
      return
    if (ts.isImportDeclaration(node)) return
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      if (ts.isJsxElement(node)) visit(node.openingElement, edits)
      children(node.children, edits)
      return
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!hasLetters(node.text) || isData(node) || lonelyWord(node.text, node)) return
      if (!use(node.text)) return
      const call = `__t(${JSON.stringify(node.text)})`
      const text = ts.isJsxAttribute(node.parent) ? `{${call}}` : call
      edits.push({ from: node.getStart(source), to: node.end, text })
      return
    }
    if (ts.isTemplateExpression(node)) {
      let key = node.head.text
      node.templateSpans.forEach((s, i) => (key += `{${i}}${s.literal.text}`))
      if (hasLetters(key) && !isData(node) && use(key)) {
        const args = node.templateSpans.map((s) => printNode(s.expression))
        edits.push({
          from: node.getStart(source),
          to: node.end,
          text: `__t(${JSON.stringify(key)}, ${args.join(', ')})`,
        })
        return
      }
    }
    ts.forEachChild(node, (c) => visit(c, edits))
  }

  /** Text and simple expressions that stand next to each other are one sentence. */
  function children(nodes: ts.NodeArray<ts.JsxChild>, edits: Edit[]): void {
    let run: ts.JsxChild[] = []
    const flush = (): void => {
      if (run.length > 0) sentence(run, edits)
      run = []
    }
    for (const n of nodes) {
      const simple =
        ts.isJsxText(n) ||
        (ts.isJsxExpression(n) && !!n.expression && !n.dotDotDotToken && !containsJsx(n))
      if (simple) run.push(n)
      else {
        flush()
        visit(n, edits)
      }
    }
    flush()
  }

  function sentence(run: ts.JsxChild[], edits: Edit[]): void {
    let key = ''
    const args: ts.Expression[] = []
    for (const n of run) {
      if (ts.isJsxText(n)) key += decode(jsxText(n.text))
      else if (ts.isJsxExpression(n) && n.expression) {
        if (ts.isStringLiteral(n.expression) && !n.expression.text.trim()) key += n.expression.text
        else key += `{${args.push(n.expression) - 1}}`
      }
    }
    const trimmed = key.trim()
    if (
      hasLetters(trimmed) &&
      run.some((n) => ts.isJsxText(n) && hasLetters(n.text)) &&
      use(trimmed)
    ) {
      const lead = /^\s/.test(key) ? '{" "}' : ''
      const tail = /\s$/.test(key) ? '{" "}' : ''
      const text = JSON.stringify(trimmed)
      const call =
        args.length > 0 ? `__tx(${text}, ${args.map(printNode).join(', ')})` : `__t(${text})`
      edits.push({
        from: (run[0] as ts.Node).pos,
        to: (run[run.length - 1] as ts.Node).end,
        text: `${lead}{${call}}${tail}`,
      })
      return
    }
    for (const n of run) {
      if (!ts.isJsxText(n)) {
        visit(n, edits)
        continue
      }
      if (run.length === 1) continue
      const own = decode(jsxText(n.text))
      if (!hasLetters(own) || !known(own.trim())) continue
      use(own.trim())
      const lead = /^\s/.test(own) ? '{" "}' : ''
      const tail = /\s$/.test(own) ? '{" "}' : ''
      edits.push({
        from: n.pos,
        to: n.end,
        text: `${lead}{__t(${JSON.stringify(own.trim())})}${tail}`,
      })
    }
  }

  const body = print(0, code.length, [...source.statements])
  return {
    code: changed ? `import { t as __t, tx as __tx } from '@/lib/i18n'\n${body}` : code,
    found,
    changed,
  }
}
