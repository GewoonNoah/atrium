import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from 'react'
import {
  Editor,
  createModelFromHtml,
  exportContent,
  redo,
  undo,
} from 'roosterjs-content-model-core'
import { formatImageWithContentModel, getFormatState } from 'roosterjs-content-model-api'
import { mergeModel } from 'roosterjs-content-model-dom'
import {
  AutoFormatPlugin,
  EditPlugin,
  HyperlinkPlugin,
  ImageEditPlugin,
  PastePlugin,
  ShortcutPlugin,
  TableEditPlugin,
} from 'roosterjs-content-model-plugins'
import type {
  ContentModelDocument,
  ContentModelFormatState,
  EditorPlugin,
  IEditor,
  PluginEvent,
  ReadonlyContentModelBlock,
  SetEditorStyle,
} from 'roosterjs-content-model-types'
import type { MailPicture } from '@/api/mail'
import { getDarkColor } from 'roosterjs-color-utils'
import {
  MAIL_FONT,
  MAIL_SIZE,
  QUOTE_ID,
  SIGN_ID,
  elementText,
  partsOf,
  pictureHtml,
  readHtml,
  textToHtml,
} from '@/lib/mailRich'
import { RichTools, pictureIn } from './RichTools'

export interface RichChange {
  html: string
  text: string
  words: string
  sign: string
  /** Atrium changed it, and not the person. */
  own: boolean
}

export interface RichHandle {
  /** Tells what changed right away, before something is done with the mail. */
  flush: () => void
  focus: () => void
  focusStart: () => void
  /** What is between the start of the line and the caret. */
  beforeCaret: () => string
  /** Puts text at the caret, in the place of the last `back` characters. */
  insertText: (text: string, back?: number) => void
  insertHtml: (html: string) => void
  /** Puts a picture at the caret, or in the place of the one that is selected, as wide as that was. */
  insertPicture: (picture: MailPicture) => void
  /** Selects a text, to type over it. */
  select: (text: string) => boolean
  /** Another text above the signature and the old mail. */
  setWords: (text: string) => void
  setAll: (html: string) => void
  /** Another signature or old mail. With `was` only when it still says that. */
  setPart: (id: typeof SIGN_ID | typeof QUOTE_ID, html: string, was?: string) => void
  partText: (id: typeof SIGN_ID | typeof QUOTE_ID) => string | null
}

/** The line around a picture that is selected. */
const PICTURE_LINE = '#16877a'

/** Tells what was done to a picture that is still selected, such as another size. */
class PictureEdit extends ImageEditPlugin {
  settle(): void {
    if (this.editor && this.isEditing) this.applyFormatWithContentModel(this.editor, false, true)
  }
  /** How wide the picture is that has handles now. */
  width(): number | undefined {
    return this.isEditing ? this.imageEditInfo?.widthPx : undefined
  }
}

const isDark = (): boolean => document.documentElement.dataset.theme === 'dark'
/** The mail is on the background of Atrium, which is darker than that of Outlook. */
const DARK_BASE = 7
const dom = { htmlToDOM: readHtml }
const toModel = (html: string): ContentModelDocument =>
  createModelFromHtml(html, undefined, dom) ?? { blockGroupType: 'Document', blocks: [] }

/**
 * The policy of the page allows no style elements, so the rules that the editor makes, such as the
 * line around a selected picture, go in sheets without one.
 */
function ownStyles(): { set: SetEditorStyle; end: () => void } {
  const sheets = new Map<string, CSSStyleSheet>()
  return {
    set: (core, key, rule, sub) => {
      let sheet = sheets.get(key)
      if (!sheet) {
        if (!rule) return
        sheet = new CSSStyleSheet()
        sheets.set(key, sheet)
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      }
      const root = `#${CSS.escape(core.physicalRoot.id)}`
      const where = !sub
        ? root
        : typeof sub === 'string'
          ? `${root}::${sub}`
          : sub.map((s) => `${root} ${s}`).join(',')
      sheet.replaceSync(rule ? `${where} {${rule}}` : '')
    },
    end: () => {
      const mine = new Set(sheets.values())
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => !mine.has(s))
    },
  }
}

const blockOf = (model: { blocks: readonly ReadonlyContentModelBlock[] }, id: string): number =>
  model.blocks.findIndex(
    (b) =>
      b.blockType === 'BlockGroup' &&
      b.blockGroupType === 'FormatContainer' &&
      (b.format as { id?: string }).id === id,
  )

/** Where a text is in the editor, when it is in one piece. */
function rangeOf(root: Node, text: string): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const at = walker.currentNode.nodeValue?.indexOf(text) ?? -1
    if (at < 0) continue
    const range = document.createRange()
    range.setStart(walker.currentNode, at)
    range.setEnd(walker.currentNode, at + text.length)
    return range
  }
  return null
}

let count = 0

/**
 * The text of a mail with its formatting, made with the editor of Outlook (roosterjs). It is only
 * given its content once; later changes from outside go through the handle.
 */
export default function RichText({
  html,
  handle,
  label,
  paper = false,
  onReady,
  onChange,
  onCaret,
  onPicture,
}: {
  html: string
  handle: RefObject<RichHandle | null>
  onReady: (handle: RichHandle) => void
  label: string
  /** Always on white, the way people get it. */
  paper?: boolean
  onChange: (change: RichChange) => void
  onCaret: () => void
  onPicture: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [editor, setEditor] = useState<IEditor | null>(null)
  const [format, setFormat] = useState<ContentModelFormatState>({
    fontName: MAIL_FONT,
    fontSize: MAIL_SIZE,
  })
  const calls = useRef({ onChange, onCaret, onReady })
  useEffect(() => {
    calls.current = { onChange, onCaret, onReady }
  })
  const flush = useRef<(own?: boolean) => void>(() => undefined)
  const pictures = useRef<PictureEdit | null>(null)
  const first = useRef({ html, paper })

  useEffect(() => {
    const div = host.current
    if (!div) return
    count += 1
    div.id = `mail-text-${count}`
    let made: IEditor | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let last = ''
    const dark = (): boolean => !first.current.paper && isDark()
    const tell = (own = false): void => {
      clearTimeout(timer)
      timer = undefined
      if (!made || made.isDisposed()) return
      const now = exportContent(made)
      if (now === last) return
      last = now
      calls.current.onChange({ html: now, ...partsOf(div), own })
    }
    const look = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        if (!made || made.isDisposed()) return
        setFormat(getFormatState(made))
        calls.current.onCaret()
      })
    }
    // The handles of a picture keep their events to themselves.
    const dragged = (): void => {
      if (pictures.current?.width() !== undefined) look()
    }
    document.addEventListener('pointerup', dragged, true)
    const watcher: EditorPlugin = {
      getName: () => 'Atrium',
      initialize: () => undefined,
      dispose: () => undefined,
      onPluginEvent: (event: PluginEvent) => {
        if (/^(input|contentChanged|compositionEnd)$/.test(event.eventType)) {
          clearTimeout(timer)
          timer = setTimeout(tell, 150)
        }
        if (/^(input|contentChanged|keyUp|mouseUp|compositionEnd)$/.test(event.eventType)) look()
      },
    }
    const styles = ownStyles()
    pictures.current = new PictureEdit({ borderColor: PICTURE_LINE })
    made = new Editor(div, {
      plugins: [
        new AutoFormatPlugin({
          autoLink: true,
          autoMailto: true,
          autoBullet: true,
          autoNumbering: true,
          autoHyphen: true,
        }),
        // In plain text Tab goes to the next field, as everywhere else in Atrium.
        new EditPlugin({
          handleTabKey: {
            indentList: true,
            indentTable: true,
            appendTableRow: true,
            indentMultipleBlocks: false,
            indentParagraph: false,
          },
        }),
        new PastePlugin(),
        new ShortcutPlugin(),
        new TableEditPlugin(),
        new HyperlinkPlugin(undefined, '_blank'),
        pictures.current,
        watcher,
      ],
      initialModel: toModel(first.current.html),
      defaultSegmentFormat: { fontFamily: MAIL_FONT, fontSize: MAIL_SIZE },
      trustedHTMLHandler: dom,
      coreApiOverride: { setEditorStyle: styles.set },
      inDarkMode: dark(),
      doNotAdjustEditorColor: true,
      imageSelectionBorderColor: PICTURE_LINE,
      getDarkColor: (color) => getDarkColor(color, DARK_BASE),
    })
    setEditor(made)
    flush.current = tell
    tell(true)
    const theme = new MutationObserver(() => made?.setDarkModeState(dark()))
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    return () => {
      if (timer !== undefined) tell()
      cancelAnimationFrame(frame)
      theme.disconnect()
      document.removeEventListener('pointerup', dragged, true)
      made?.dispose()
      styles.end()
      flush.current = () => undefined
      setEditor(null)
    }
  }, [])

  useImperativeHandle(handle, () => {
    const root = (): HTMLDivElement | null => host.current
    const start = (): void => {
      const div = root()
      if (!div || !editor) return
      const range = document.createRange()
      range.setStart(div.firstElementChild ?? div, 0)
      range.collapse(true)
      editor.setDOMSelection({ type: 'range', range, isReverted: false })
      editor.focus()
      div.scrollTop = 0
    }
    const partOf = (id: string): Element | undefined =>
      [...(root()?.children ?? [])].find((el) => el.id === id)
    const insert = (model: ContentModelDocument): void =>
      editor?.formatContentModel((target, context) => {
        mergeModel(target, model, context, { mergeFormat: 'keepSourceEmphasisFormat' })
        return true
      })
    return {
      flush: () => {
        pictures.current?.settle()
        flush.current()
      },
      focus: () => editor?.focus(),
      focusStart: start,
      beforeCaret: () => {
        const at = editor?.getDOMSelection()
        if (at?.type !== 'range' || !at.range.collapsed) return ''
        const { startContainer: node, startOffset } = at.range
        const block = (node instanceof Element ? node : node.parentElement)?.closest(
          'div,p,li,td,blockquote',
        )
        if (!block) return ''
        const range = document.createRange()
        range.setStart(block, 0)
        range.setEnd(node, startOffset)
        return range.toString().replace(/\u200b/g, '')
      },
      insertText: (text, back = 0) => {
        if (!editor) return
        editor.focus()
        const at = editor.getDOMSelection()
        if (back > 0 && at?.type === 'range' && at.range.startOffset >= back) {
          const range = at.range.cloneRange()
          range.setStart(range.startContainer, range.startOffset - back)
          editor.setDOMSelection({ type: 'range', range, isReverted: false })
        }
        insert(toModel(textToHtml(text)))
      },
      insertHtml: (more) => {
        editor?.focus()
        insert(toModel(more))
      },
      insertPicture: (p) => {
        if (!editor) return
        pictures.current?.settle()
        const old = pictureIn(editor)
        if (!old) {
          editor.focus()
          return insert(toModel(pictureHtml(p)))
        }
        editor.focus()
        formatImageWithContentModel(editor, 'replacePicture', (image) => {
          image.src = `data:${p.type};base64,${p.data}`
          image.alt = p.name
          image.dataset = {}
          image.format.width = `${old.width}px`
          image.format.height = 'auto'
        })
      },
      select: (text) => {
        const div = root()
        const range = div && rangeOf(div, text)
        if (!range || !editor) return false
        editor.setDOMSelection({ type: 'range', range, isReverted: false })
        editor.focus()
        return true
      },
      setWords: (text) => {
        editor?.formatContentModel((model) => {
          const ends = [SIGN_ID, QUOTE_ID].map((id) => blockOf(model, id)).filter((n) => n >= 0)
          const rest = ends.length > 0 ? model.blocks.slice(Math.min(...ends)) : []
          const more = toModel(textToHtml(rest.length > 0 ? `${text}\n` : text))
          model.blocks.splice(0, model.blocks.length, ...more.blocks, ...rest)
          return true
        })
        start()
        flush.current()
      },
      setAll: (all) => {
        editor?.formatContentModel((model) => {
          model.blocks.splice(0, model.blocks.length, ...toModel(all).blocks)
          return true
        })
        start()
        flush.current()
      },
      setPart: (id, inner, was) => {
        const now = partOf(id)
        if (was !== undefined && now && elementText(now).trim() !== was.trim()) return
        editor?.formatContentModel(
          (model, context) => {
            const at = blockOf(model, id)
            const quote = blockOf(model, QUOTE_ID)
            const place = at >= 0 ? at : quote >= 0 ? quote : model.blocks.length
            // Somebody who took it away does not want another one.
            if (at < 0 && was) return false
            const before = model.blocks[place - 1]
            const empty =
              before?.blockType === 'Paragraph' &&
              before.segments.every((x) => x.segmentType === 'Br')
            const blank = at < 0 && inner && !empty ? '<div><br></div>' : ''
            const blocks = inner ? toModel(`${blank}<div id="${id}">${inner}</div>`).blocks : []
            model.blocks.splice(place, at >= 0 ? 1 : 0, ...blocks)
            context.skipUndoSnapshot = 'SkipAll'
            return true
          },
          { changeSource: 'Atrium' },
        )
        flush.current(true)
      },
      partText: (id) => {
        const found = partOf(id)
        return found ? elementText(found).trim() : null
      },
    }
  }, [editor])
  useEffect(() => {
    if (editor && handle.current) calls.current.onReady(handle.current)
  }, [editor, handle])

  return (
    <>
      <RichTools
        editor={editor}
        format={format}
        pictureWidth={() => pictures.current?.width()}
        onSettle={() => pictures.current?.settle()}
        onCrop={() => pictures.current?.cropImage()}
        onStart={() => handle.current?.focusStart()}
        onPicture={onPicture}
        onUndo={() => editor && undo(editor)}
        onRedo={() => editor && redo(editor)}
      />
      <div
        ref={host}
        className={`mail-body mail-rich scroll${paper ? ' paper' : ''}`}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        dir="auto"
        spellCheck
      />
    </>
  )
}
