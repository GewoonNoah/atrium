/**
 * Makes sense of what the page of a web mailbox shows. The page script only collects; the
 * judgement is here, where it can be tested. Pure, no electron imports.
 *
 * The page speaks the language of the person, so names are lists of words in several languages and
 * there is always another way to tell when none of them fits.
 */
import type {
  MailWebBox,
  MailWebFolder,
  MailWebFolderChange,
  MailWebJob,
  MailWebNode,
  MailWebState,
} from '../../shared/ipc'
import { parseMailDate } from './mailWebDate'
import { onProvider } from './mailWebUrls'

export interface FolderFact {
  name: string
  title: string
  label: string
  text: string
  icon: string
  selected: boolean
  /** How deep it is in the tree of folders, by the groups around it. */
  depth?: number
  /** The same as the page says it, 1 for a mailbox or the favourites. Then all rows are in one list. */
  level?: number
  /** Only for a row with rows inside: whether those are there. */
  expanded?: boolean
}

export interface PageFacts {
  url: string
  title: string
  /** The page asks for a name or a password. */
  asksSignIn: boolean
  /** The mail itself is there: folders or messages. */
  app: boolean
  lang: string
  /** There is something in the search field, so the list is no folder. */
  searching: boolean
  tabs: { name: string; selected: boolean }[]
  /** Someone is writing a mail. */
  composing: boolean
  folders: FolderFact[]
}

/** A piece of text in a row, in reading order. */
export interface Leaf {
  text: string
  title: string
  bold: boolean
}

export interface RawRow {
  key: string
  label: string
  selected: boolean
  leaves: Leaf[]
  /** What the buttons of the row are called. */
  buttons?: string[]
  /** What the page says by itself, when it does. */
  unread?: boolean
  from?: string
  subject?: string
  snippet?: string
  date?: string
}

export interface MailRow {
  key: string
  from: string
  subject: string
  snippet: string
  date_text: string
  /** 0 when nothing could be made of the text. */
  date: number
  unread: boolean
  /** Only when the page tells it. */
  files?: boolean
  starred?: boolean
}

export interface FieldFact {
  found: boolean
  emails: string[]
  /** How many people are in it; the page may show only their names. */
  people: number
}

export interface ComposeFacts {
  open: boolean
  to: FieldFact
  cc: FieldFact
  bcc: FieldFact
  subject: string | null
  body: string
  /** Every email address on the page outside the text of the mail. */
  emails: string[]
  /** Those in the form of the mail itself, without who gets it: the sender, when that is shown. */
  sender?: string[]
  /** The text above the mail that this answers; null when the page does not show where that starts. */
  own?: string | null
  /** The page has marked something as the signature. */
  signed?: boolean
}

export interface Notices {
  composing: boolean
  live: string[]
  /** All text, only when the page shows little else. */
  text: string
}

const INBOX = [
  'inbox',
  'postvak in',
  'posteingang',
  'boîte de réception',
  'bandeja de entrada',
  'posta in arrivo',
  'caixa de entrada',
  'a receber',
  'indbakke',
  'inkorgen',
  'innboks',
  'saapuneet',
  'skrzynka odbiorcza',
  'doručená pošta',
  'gelen kutusu',
]

const UNREAD =
  'unread|ongelezen|ungelesen(?:e[nr]?)?|non lue?s?|no leídos?|non lett[oaie]|não lidas?|ulæst|oläst'

/** Buttons of the page by what they are called. Matched against the whole name. */
export const COMMANDS = {
  archive: '^(archive|archiveren|archivieren|archiver|archivar|archivia|arquivar)$',
  trash:
    '^(delete|verwijderen|löschen|supprimer|eliminar|elimina|excluir)( (this|dit|deze|diese|ce|cette|este)\\b.*)?$',
  seen: '^(mark as read|markeren als gelezen|als gelezen markeren|als gelesen markieren|marquer comme lu|marcar como leído|read ?/ ?unread|gelezen ?/ ?ongelezen|gelesen ?/ ?ungelesen)$',
  unread:
    '^(mark as unread|markeren als ongelezen|als ongelezen markeren|als ungelesen markieren|marquer comme non lu|marcar como no leído|read ?/ ?unread|gelezen ?/ ?ongelezen|gelesen ?/ ?ungelesen)$',
  // Only the names on a row: elsewhere one button does both, and then nobody knows what it did.
  star: "^(flag this message|vlag aan dit bericht toevoegen|diese nachricht kennzeichnen|marquer ce message d[’']un indicateur|marcar este mensaje|contrassegna questo messaggio|sinalizar esta mensagem)$",
  // Outlook can be set to mark a flag as done instead of taking it away.
  unstar:
    "^(unflag this message|mark message as complete|vlag bij dit bericht verwijderen|bericht markeren als voltooid|kennzeichnung dieser nachricht entfernen|nachricht als abgeschlossen markieren|supprimer l[’']indicateur de ce message|marquer le message comme terminé|quitar la marca de este mensaje|marcar el mensaje como completado|rimuovi contrassegno da questo messaggio|contrassegna il messaggio come completato|remover sinalizador desta mensagem|marcar mensagem como concluída)$",
  pane: '^(show navigation pane|navigatiedeelvenster weergeven|navigationsbereich anzeigen|afficher le volet de navigation|mostrar (el )?panel de navegación)$',
  newMail:
    '^(new (e-?mail|mail|message)|nieuwe? (e-?mail|mail|bericht|e-?mailbericht)|neue (e-?mail|mail|nachricht)|nouveau (message|courrier|mail)|nouvel e-?mail|nuevo (correo|mensaje)( electrónico)?|correo nuevo|nuov[oa] (messaggio|posta|e-?mail|mail)|nov[oa] (mensagem|e-?mail|correio))$',
  // Never a bare "Delete" or "Ignore": those are about a whole conversation.
  discard:
    '^(discard( draft| message)?|delete draft|concept (verwijderen|negeren|weggooien)|entwurf (verwerfen|löschen)|verwerfen|(supprimer|ignorer) le brouillon|descartar( borrador| rascunho)?|(elimina|rimuovi) bozza)$',
  // Only in the window that asks whether that is right.
  discardNow:
    '^(ok|yes|discard|delete|ja|verwijderen|negeren|verwerfen|löschen|oui|ignorer|supprimer|sí|descartar|eliminar|elimina)$',
  // In a question of the page that is only a reminder.
  sendAnyway:
    '^(send|verzenden|versturen|senden|envoyer|enviar|invia)( anyway| toch| trotzdem| quand même| de todos modos| comunque)?$|^(toch|trotzdem) (verzenden|versturen|senden)$',
  send: '^(send|verzenden|versturen|senden|envoyer|enviar|invia)$',
  reply: '^(reply|beantwoorden|antwoorden|antworten|répondre|responder|rispondi)$',
  replyAll:
    '^(reply (to )?all|allen (be)?antwoorden|iedereen beantwoorden|allen antworten|répondre à tous|responder a todos|rispondi a tutti)$',
  forward: '^(forward|doorsturen|weiterleiten|transférer|reenviar|inoltra|encaminhar)$',
  moveTo:
    '^(move( to)?|verplaatsen( naar)?|verschieben( (nach|in))?|déplacer( vers)?|mover( a)?|sposta( in)?)$',
  // Below the folders that were used last, in the menu of the button to move.
  otherFolder:
    '(another|different|other) folder|andere map|ander(en|er|em) ordner|autre dossier|otra carpeta|carpeta (diferente|distinta)|altra cartella',
  moveNow: '^(move|verplaatsen|verschieben|déplacer|mover|sposta)$',
  cancel: '^(cancel|annuleren|abbrechen|annuler|cancelar|annulla)$',
  download: '^(download|downloaden|herunterladen|télécharger|descargar|scarica|baixar|transferir)$',
  // Not the button with the filters: "Search filters, All folders, 0 filters applied".
  everywhere:
    '^(search|zoek(en)?|suchen?|rechercher|buscar|cerca|procurar|pesquisar)\\b[^,]*\\b(all|alle|allen|tous|todas|todos|tutte)\\b',
} as const

const SENT = [
  /\b(message|e-?mail|mail)( has been| was)? sent\b/i,
  /\b(bericht|e-?mail)( is| werd)? (verzonden|verstuurd)\b/i,
  /\b(nachricht|e-?mail)( wurde)? gesendet\b/i,
  /\bmessage (a été )?envoyé\b/i,
  /\b(mensaje|correo) enviado\b/i,
]

const SAVED = [
  /\bdraft (was )?saved\b/i,
  /\bsaved (to|in) drafts\b/i,
  /\bconcept(bericht)? (is )?opgeslagen\b/i,
  /\bentwurf (wurde )?gespeichert\b/i,
  /\bbrouillon enregistré\b/i,
  /\bborrador guardado\b/i,
]

/**
 * What Outlook asks for a mail that names an attachment and has none, or that has no subject. Whoever
 * pressed Send in Atrium has decided that already. Any other question is for the person.
 */
const REMINDER = [
  /\bforg(ot|otten) to attach\b|\bmissing (an )?attachment\b|\battachment reminder\b/i,
  /\bvergeten\b.{0,40}\b(bijlage|bestand)|\bbijlage\b.{0,40}\bvergeten\b|\bbijlage ontbreekt\b/i,
  /\banlage\b.{0,60}\bvergessen\b|\bvergessen\b.{0,60}\b(anlage|anzufügen)|\banlage fehlt\b/i,
  /\boublié\b.{0,60}\b(pièce jointe|joindre)|\bolvidado?\b.{0,60}\badjunt/i,
  /\b(without a|no|missing) subject\b|\b(zonder|geen) onderwerp\b|\b(ohne|kein(en)?) betreff\b/i,
  /\bsans objet\b|\bsin asunto\b/i,
]

/** Something that the page asks in a window of its own. */
export interface Question {
  text: string
  buttons: string[]
}

/** The button with which a mail goes out after a mere reminder. null for every other question. */
export function goesOnWith({ text, buttons }: Question): string | null {
  if (!REMINDER.some((pattern) => pattern.test(text))) return null
  const send = buttons.filter((name) => new RegExp(COMMANDS.sendAnyway, 'iu').test(name))
  return send.length === 1 ? send[0]! : null
}

/** The same as one pattern, for the page: it can say so in plain text next to the mail. */
export const SAVED_WORDS = SAVED.map((pattern) => pattern.source).join('|')

const TIME = /\b\d{1,2}[:.]\d{2}\b/
const DAY = /\b\d{1,4}[-/.]\d{1,2}([-/.]\d{2,4})?\b/

export const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim()

const toNumber = (text: string): number => Number(text.replace(/\D/g, '').slice(0, 7))

const ITEMS = 'items?|berichten|elementen|elemente|éléments'
const NUMBER = String.raw`(\d[\d.,'\s]*)`

/**
 * How a page writes a folder with its numbers, always up to the end: a name can have numbers of its
 * own, such as "2022 Q1", "Contracts 2024-2025" or "Clients (1)".
 */
const COUNTED: { pattern: RegExp; total?: number; unread?: number }[] = [
  // "Inbox - 1,024 items (12 unread)", in any language.
  {
    pattern: new RegExp(
      String.raw`^(.+?)\s*[-–]\s*${NUMBER}[^\d()]*\(${NUMBER}\+?\s*\p{L}[^\d()]*\)$`,
      'u',
    ),
    ...{ total: 2, unread: 3 },
  },
  { pattern: new RegExp(String.raw`^(.+?)\s*[-–]\s*${NUMBER}(?:${ITEMS})$`, 'iu'), total: 2 },
  {
    pattern: new RegExp(String.raw`^(.+?)\s*\(${NUMBER}\+?\s*(?:${UNREAD})\)$`, 'iu'),
    unread: 2,
  },
  { pattern: new RegExp(String.raw`^(.+?)\s+${NUMBER}\+?\s*(?:${UNREAD})$`, 'iu'), unread: 2 },
  { pattern: new RegExp(String.raw`^(.+?)\s+${NUMBER}(?:${ITEMS})$`, 'iu'), total: 2 },
]

/** The name of a folder and the numbers that the page wrote behind it. */
function counted(text: string): { name: string; total?: number; unread?: number } {
  const all = tidy(text)
  for (const { pattern, total, unread } of COUNTED) {
    const found = pattern.exec(all)
    if (!found) continue
    return {
      name: tidy(found[1] ?? ''),
      ...(total && { total: toNumber(found[total] ?? '') }),
      ...(unread && { unread: toNumber(found[unread] ?? '') }),
    }
  }
  return { name: all }
}

/** "Inbox - 1,024 items (12 unread)", "Inbox 12 unread" or the 12 next to the name. */
export function countIn(folder: FolderFact): number {
  for (const text of [folder.title, folder.label, folder.text]) {
    const { unread } = counted(text)
    if (unread !== undefined) return unread
  }
  // Numbers in the name itself count nothing.
  const text = tidy(folder.text)
  const name = nameOfFolder(folder)
  const at = text.indexOf(name)
  const beside = /\d[\d.,']*/.exec(at < 0 ? text : text.slice(at + name.length))
  return beside ? toNumber(beside[0]) : 0
}

const namesInbox = (value: string): boolean => {
  const text = tidy(value).toLowerCase()
  return INBOX.some((name) => text === name || text.startsWith(`${name} `))
}

function inboxOf(folders: FolderFact[], url: string): FolderFact | undefined {
  const path = decodeURIComponent(url.replace(/%(?![0-9a-f]{2})/gi, '%25')).toLowerCase()
  const atInbox = /\/mail\/(\d+\/)?([^/]+@[^/]+\/)?(inbox(\/|$)|\?|$)/.test(path)
  return (
    folders.find((f) => namesInbox(f.name)) ??
    folders.find((f) => namesInbox(f.title) || namesInbox(f.label)) ??
    folders.find((f) => /^(mail)?inbox$/i.test(f.icon)) ??
    // A language that is not in the list: the page opens in the inbox.
    (atInbox ? folders.find((f) => f.selected) : undefined)
  )
}

const FOCUSED =
  /^(focused|prioriteit|met prioriteit|relevant|prioritaires?|prioritarios?|evidenza|posta in evidenza|destaques?|fokus(erad|erede|eret)?)$/i
const OTHER =
  /^(other|overige?|andere|sonstige|autres?|otros|altr[oai]|altra posta|outr[oa]s?|andet|övrigt|annet)$/i

export type InboxTab = 'focused' | 'other' | ''

/** Outlook can split the inbox in two. Each part is a list of its own; null when there is one list. */
export function inboxTabs(
  facts: PageFacts,
): { focused: string; other: string; selected: InboxTab } | null {
  const bare = (name: string): string => tidy(name.replace(/[\d.,()+]+/g, ' '))
  const focused = facts.tabs.find((tab) => FOCUSED.test(bare(tab.name)))
  const other = facts.tabs.find((tab) => OTHER.test(bare(tab.name)))
  if (!focused || !other) return null
  const selected = other.selected ? 'other' : focused.selected ? 'focused' : ''
  return { focused: focused.name, other: other.name, selected }
}

/** How many mails the page says that there are in the inbox, in all its parts. */
export function inboxTotal(facts: PageFacts): number | undefined {
  const inbox = inboxOf(facts.folders, facts.url)
  return inbox && totalIn(inbox)
}

/** How much is unread in the inbox, and which rows of its list are. */
export interface Unread {
  count: number
  rows: string[]
}

/** A new mail in a conversation keeps its key. The same time can come with and without its seconds. */
export const unreadRows = (rows: Pick<MailRow, 'key' | 'unread' | 'date'>[]): string[] =>
  rows.filter((row) => row.unread).map((row) => `${row.key} ${Math.floor(row.date / 60_000)}`)

/** How much of the new unread mail did not come in the list. */
export function missingIn(before: Unread, now: Unread): number {
  const known = new Set(before.rows)
  return now.count - before.count - now.rows.filter((row) => !known.has(row)).length
}

/** The tabs that are selected, without counts. The same names give the same `all`. */
export function tabsOf(facts: PageFacts): { all: string; selected: string } {
  const names = (tabs: PageFacts['tabs']): string =>
    JSON.stringify(tabs.map((tab) => tidy(tab.name.replace(/[\d.,()+]+/g, ' '))))
  return { all: names(facts.tabs), selected: names(facts.tabs.filter((tab) => tab.selected)) }
}

/** A row in the tree for the script in the page: where it is, and all it says, so never another. */
const rowKey = (facts: PageFacts, f: FolderFact): string =>
  `${facts.folders.indexOf(f)}|${f.title || f.label || f.text}`

/** What opens the inbox in the tree of the page. */
export function inboxKey(facts: PageFacts): string | null {
  const inbox = inboxOf(facts.folders, facts.url)
  return inbox ? rowKey(facts, inbox) : null
}

const SENT_ITEMS =
  /^(sent ?items|verzonden items|gesendete elemente|éléments envoyés|elementos enviados|posta inviata|itens enviados)$/i

/** The app knows the path, the command line can also ask for the folder by role. */
export function inSentItems(
  job: Pick<MailWebJob, 'action' | 'folder' | 'path' | 'whole' | 'near'>,
): boolean {
  const place = job.action === 'list' ? job : job.near
  if (job.action !== 'list' && !(job.action === 'read' && job.whole && !job.near?.text))
    return false
  return place?.path ? SENT_ITEMS.test(place.path) : place?.folder === 'sent'
}

/** A candidate only. Outlook must also confirm the standard Sent Items address after the click. */
export function sentFolder(facts: PageFacts): MailWebFolder | null {
  const matches = placed(facts).filter(
    ({ folder, row }) =>
      folder.depth === 0 && (SENT_ITEMS.test(folder.name) || SENT_ITEMS.test(row.name)),
  )
  return matches.length === 1 ? matches[0]!.folder : null
}

/** Whether the list in the page is the inbox, and not another folder or what a search found. */
export function showsInbox(box: Pick<MailWebBox, 'provider'>, facts: PageFacts): boolean {
  if (facts.searching) return false
  if (box.provider === 'gmail-web') {
    // Promotions and the like are tabs of the inbox. The first is what Gmail itself calls new mail.
    const at = facts.tabs.findIndex((tab) => tab.selected)
    return at <= 0 && /^(#inbox)?$/.test(hashOf(facts.url))
  }
  const inbox = inboxOf(facts.folders, facts.url)
  if (inbox?.selected) return true
  // It can be there twice, in the favourites and in the tree, and only one of them is selected.
  const selected = facts.folders.find((f) => f.selected)
  return (
    !!inbox &&
    !!selected &&
    (selected.level ?? 2) === 2 &&
    namesInbox(selected.name || selected.title)
  )
}

/** What the page says about its list besides the rows. */
export interface Extent {
  busy: boolean
  /** There is nothing to scroll to. */
  fits: boolean
  /** The text of a mail is there, which can be in the place of the list. */
  reading: boolean
}

/**
 * Whether these are all messages of the inbox, or of the part of it that is open. An empty list can
 * also be one that did not load yet or is out of sight: null is when nothing says that it is empty.
 */
export function wholeInbox(
  box: Pick<MailWebBox, 'provider'>,
  facts: PageFacts,
  rows: number,
  { busy, fits, reading }: Extent,
): boolean | null {
  // Gmail has more on the next page.
  if (rows > 0) return box.provider !== 'gmail-web' && fits && !busy
  const inbox = inboxOf(facts.folders, facts.url)
  const total = inbox && totalIn(inbox)
  if (total === 0) return true
  if (busy) return null
  // With two parts the total is of both, and their tabs show that the list is on the screen.
  if (inboxTabs(facts)) return true
  return total !== undefined || reading ? null : true
}

const hashOf = (url: string): string => (url.includes('#') ? url.slice(url.indexOf('#')) : '')

export function unreadIn(facts: PageFacts): number | null {
  const inbox = inboxOf(facts.folders, facts.url)
  if (inbox) return countIn(inbox)
  const title = /^\((\d[\d.,]*)\+?\)/.exec(facts.title)
  return title?.[1] ? toNumber(title[1]) : null
}

/** "elsewhere" is a page that is not the mail: a sign-in, unless it is only passing by. */
export function readFacts(
  box: MailWebBox,
  facts: PageFacts,
): {
  status: Exclude<MailWebState['status'], 'asleep' | 'failed'> | 'elsewhere'
  unread: number | null
  /** Only when the mail is there; undefined keeps what was known. */
  folders?: MailWebFolder[]
} {
  if (!onProvider(box, facts.url)) {
    if (!facts.url || facts.url === 'about:blank') return { status: 'loading', unread: null }
    return { status: facts.asksSignIn ? 'signed_out' : 'elsewhere', unread: null }
  }
  if (facts.app) {
    const folders = foldersOf(box, facts)
    return { status: 'ready', unread: unreadIn(facts), ...(folders.length ? { folders } : {}) }
  }
  return { status: facts.asksSignIn ? 'signed_out' : 'loading', unread: null }
}

/** Folders that are headings of the tree, or something else than a folder. */
const NOT_FOLDERS =
  /^(favou?rites?|favorieten|favoriten|favoris|favoritos|preferiti|folders?|mappen|ordner|dossiers|carpetas|cartelle|pastas|groups?|groepen|gruppen|groupes|grupos|gruppi|grupper|search folders?|zoekmappen|suchordner|dossiers de recherche|categories|categorie[eë]n|kategorien|catégories|categorías|categorie|categorias)$/i

/** "Inbox - 1,024 items (12 unread)" is "Inbox". */
function nameOfFolder(f: FolderFact): string {
  // A title is the name; a year can be one. Elsewhere a number is the count, not the name.
  const title = counted(f.title).name
  if (title) return title
  const label = counted(f.label).name
  if (label && !/^\d/.test(label)) return label
  const own = tidy(counted(f.text).name.replace(/\d[\d.,']*\s*$/, ''))
  if (own) return own
  // The page's own word ("sentitems"), better than nothing.
  return f.name ? f.name.charAt(0).toUpperCase() + f.name.slice(1) : ''
}

const GMAIL_FOLDERS: [string, string][] = [
  ['#inbox', 'Inbox'],
  ['#starred', 'Starred'],
  ['#snoozed', 'Snoozed'],
  ['#sent', 'Sent'],
  ['#drafts', 'Drafts'],
  ['#imp', 'Important'],
  ['#all', 'All mail'],
  ['#spam', 'Spam'],
  ['#trash', 'Trash'],
]

/** Between the names of a folder and of what it is in. Names have slashes of their own. */
export const INSIDE = ' > '
const MAX_FOLDERS = 1000

/** A folder with its row in the tree. */
interface Placed {
  folder: MailWebFolder
  row: FolderFact
}

const JUNK =
  /^(junk( ?e-?mail)?|spam|ongewenste e-?mail|junk-e-mail|courrier ind[eé]sirable|correo no deseado|posta indesiderata|lixo eletr[oôó]nico)$/i
const TRASH =
  /^(deleted ?items|trash|verwijderde items|gel[oö]schte (elemente|objekte)|[eé]l[eé]ments supprim[eé]s|elementos eliminados|posta eliminata|itens (exclu[ií]dos|eliminados))$/i

function thrownAway(f: FolderFact): MailWebFolder['role'] {
  const names = [tidy(f.name), nameOfFolder(f)]
  if (names.some((name) => TRASH.test(name))) return 'trash'
  return names.some((name) => JUNK.test(name)) ? 'junk' : undefined
}

/** "Clients - 3,308 items (0 unread)" is 3308. */
const totalIn = (f: FolderFact): number | undefined => counted(f.title).total

/** Rows below each other as folders, each with the names of what it is in. */
function place(rows: FolderFact[], depthOf: (f: FolderFact) => number, above: string[]): Placed[] {
  const isFolder = (f: FolderFact): boolean => {
    const name = nameOfFolder(f)
    return !!name && !NOT_FOLDERS.test(name) && name.length <= 120
  }
  const top = Math.min(...rows.filter(isFolder).map(depthOf))
  const inside: { depth: number; name: string }[] = []
  const out: Placed[] = []
  for (const row of rows) {
    if (!isFolder(row)) continue
    const name = nameOfFolder(row)
    const depth = depthOf(row)
    while (inside.length > 0 && inside.at(-1)!.depth >= depth) inside.pop()
    const total = totalIn(row)
    const role = inside.length === 0 ? thrownAway(row) : undefined
    out.push({
      row,
      folder: {
        key: [...above, ...inside.map((f) => f.name), name].join(INSIDE),
        name,
        unread: countIn(row),
        depth: Math.min(depth - top, 6) + above.length,
        selected: row.selected,
        ...(total === undefined ? {} : { total }),
        ...(role ? { role } : {}),
        ...(row.expanded === undefined ? {} : { open: row.expanded }),
      },
    })
    inside.push({ depth, name })
  }
  return out
}

interface Root {
  row: FolderFact
  rows: FolderFact[]
  favourites: boolean
}

/** The favourites and the mailboxes that the tree starts with, each with what is in it. */
function rootsOf(facts: PageFacts): Root[] {
  const roots: Root[] = []
  for (const row of facts.folders) {
    if (row.level === 1) {
      const favourites = NOT_FOLDERS.test(nameOfFolder(row))
      roots.push({ row, rows: [], favourites })
    } else roots.at(-1)?.rows.push(row)
  }
  // Without anything to open it is a button, such as "Go to groups".
  return roots.filter((root) => root.row.expanded !== undefined || root.rows.length > 0)
}

function placed(facts: PageFacts): Placed[] {
  const once = (list: Placed[]): Placed[] => [
    ...new Map(list.map((p) => [p.folder.key.toLowerCase(), p])).values(),
  ]
  const roots = rootsOf(facts)
  if (roots.length === 0) {
    // The groups around a row say how deep it is. A folder can be there twice, in the favourites
    // and in the tree: the tree is the later one.
    const list = once(place(facts.folders, (f) => f.level ?? f.depth ?? 0, []))
    return list.sort((a, b) => facts.folders.indexOf(a.row) - facts.folders.indexOf(b.row))
  }
  const level = (f: FolderFact): number => f.level ?? 2
  const favourites = roots.filter((r) => r.favourites).flatMap((r) => place(r.rows, level, []))
  const [own, ...others] = roots.filter((r) => !r.favourites)
  // The favourites are all there is to see while the mailbox itself is closed.
  if (!own?.rows.length) return once(favourites)
  const list = place(own.rows, level, [])
  // Another mailbox in the same page, such as an online archive: a folder with all of it inside.
  for (const { row, rows } of others) {
    list.push(...place([row], level, []), ...place(rows, level, [nameOfFolder(row)]))
  }
  const seen = once(list)
  const shown = favourites.find((f) => f.folder.selected)
  if (shown && !seen.some((f) => f.folder.selected)) {
    const same = seen.find((f) => f.folder.name === shown.folder.name)
    if (same) same.folder.selected = true
  }
  return seen
}

/**
 * The folders of the page, in the order and depth it shows them. A page that sleeps keeps what was
 * known, so this is only for a page where the mail is.
 */
export function foldersOf(box: Pick<MailWebBox, 'provider'>, facts: PageFacts): MailWebFolder[] {
  if (box.provider === 'gmail-web') {
    const at = hashOf(facts.url).split('?')[0] || '#inbox'
    const inbox = unreadIn(facts) ?? 0
    return GMAIL_FOLDERS.map(([key, name]) => ({
      key,
      name,
      unread: key === '#inbox' ? inbox : 0,
      depth: 0,
      selected: at === key,
    }))
  }
  return placed(facts)
    .slice(0, MAX_FOLDERS)
    .map(({ folder }) => folder)
}

/** The mailbox itself, when the page has it closed so that none of its folders are there. */
export function closedMailbox(facts: PageFacts): string | null {
  const own = rootsOf(facts).find((root) => !root.favourites)
  return own?.row.expanded === false ? rowKey(facts, own.row) : null
}

/** What to press now to get to a folder. */
export type FolderStep = 'there' | { press: string; how: MailWebFolderChange } | null

/**
 * The next step to a folder: a folder that it is in has to show what is inside first. null when it is
 * not there (yet).
 */
export function stepTo(facts: PageFacts, key: string, how: MailWebFolderChange): FolderStep {
  const want = key.toLowerCase()
  const all = placed(facts)
  const hit = all.find((p) => p.folder.key.toLowerCase() === want)
  if (hit) {
    const there =
      how === 'open'
        ? hit.folder.selected
        : (hit.folder.open ?? how === 'collapse') === (how === 'expand')
    if (there || (how !== 'open' && hit.folder.open === undefined)) return 'there'
    return { press: rowKey(facts, hit.row), how }
  }
  const above = all
    .filter((p) => want.startsWith(p.folder.key.toLowerCase() + INSIDE))
    .sort((a, b) => b.folder.key.length - a.folder.key.length)[0]
  if (above?.folder.open !== false) return null
  return { press: rowKey(facts, above.row), how: 'expand' }
}

/** The folders that somebody can mean: by the whole key, else by the name, else by the end of it. */
export function foldersNamed(folders: MailWebFolder[], asked: string): MailWebFolder[] {
  const bare = (text: string): string =>
    tidy(text)
      .toLowerCase()
      .replace(/\s*>\s*/g, INSIDE)
  const want = bare(asked)
  for (const fits of [
    (f: MailWebFolder) => bare(f.key) === want,
    (f: MailWebFolder) => bare(f.name) === want,
    (f: MailWebFolder) => bare(f.key).endsWith(INSIDE + want),
  ]) {
    const found = folders.filter(fits)
    if (found.length > 0) return found
  }
  return []
}

/** The name of the inbox in the tree, as the page calls it. */
export function inboxName(facts: PageFacts): string {
  const inbox = inboxOf(facts.folders, facts.url)
  return inbox ? nameOfFolder(inbox) : ''
}

/** A row of the window in which Outlook asks where a mail has to go. */
export interface MoveRow {
  title: string
  level: number
  expanded?: boolean
  /** The folder that the mail is in now. */
  disabled: boolean
}
export type MoveStep = 'here' | { row: number; how: 'choose' | 'expand' } | null

/**
 * What to press to choose a folder, by its whole key. null when it is not there, or not for sure: a
 * mail must never end up in another folder than the one that was asked for.
 */
export function moveStep(rows: MoveRow[], key: string): MoveStep {
  const bare = (text: string): string => tidy(text).toLowerCase()
  const want = bare(key)
  // The mailbox itself is the first row. Another one, such as an archive, has its name in the keys.
  const rooted = rows[0]?.level === 1 && (rows[0].expanded !== undefined || rows[1]?.level === 2)
  const above: { level: number; path: string }[] = []
  let mailboxes = 0
  // A favourite says nothing about where a folder is, so what is below those never counts.
  let favourites = false
  const paths = rows.map(({ title, level }) => {
    if (level === 1) favourites = NOT_FOLDERS.test(tidy(title))
    if (favourites) return null
    while (above.length > 0 && above.at(-1)!.level >= level) above.pop()
    const own = rooted && level === 1 && (mailboxes += 1) === 1
    const parent = above.at(-1)?.path ?? ''
    const path = own ? '' : [parent, bare(title)].filter(Boolean).join(INSIDE)
    above.push({ level, path })
    return path
  })
  const hits = paths.flatMap((path, i) => (path && path === want ? [i] : []))
  if (hits.length > 1) return null
  const [hit] = hits
  if (hit !== undefined) return rows[hit]!.disabled ? 'here' : { row: hit, how: 'choose' }
  const closed = rows
    .flatMap((row, i) => {
      const path = paths[i] ?? null
      return path === null || row.expanded !== false ? [] : [{ i, path }]
    })
    .filter(({ path }) => !path || want.startsWith(path + INSIDE))
    .sort((a, b) => b.path.length - a.path.length)[0]
  return closed ? { row: closed.i, how: 'expand' } : null
}

const isDate = (leaf: Leaf): boolean =>
  TIME.test(leaf.title) ||
  (leaf.text.length <= 24 && (TIME.test(leaf.text) || DAY.test(leaf.text)) && !/@/.test(leaf.text))

/** A row in the order sender, subject, date and first words, wherever the date is. */
const STAR = new RegExp(COMMANDS.star, 'iu')
const UNSTAR = new RegExp(COMMANDS.unstar, 'iu')

/** Its button says what it would do, so the other way around how it is. */
function starredBy(buttons: string[]): boolean | undefined {
  if (buttons.some((name) => UNSTAR.test(name))) return true
  return buttons.some((name) => STAR.test(name)) ? false : undefined
}

export function parseRow(raw: RawRow, lang = '', now = Date.now()): MailRow {
  // Only a title with a time is sure to be the date; a subject can look like one.
  const date =
    raw.leaves.find((l) => TIME.test(l.title)) ?? raw.leaves.slice(1).find((l) => isDate(l))
  const texts = raw.leaves.filter((leaf) => leaf !== date)
  const named = texts.findIndex((leaf) => /\S@\S/.test(leaf.title))
  const [sender, subject, ...rest] = texts.slice(Math.max(0, named))
  const address = sender && /[^\s<>;,]+@[^\s<>;,]+/.exec(sender.title)?.[0]
  const shownFrom =
    address && !sender.text.includes(address) ? `${sender.text} <${address}>` : (sender?.text ?? '')

  let unread = raw.unread
  if (unread === undefined) {
    // The states come before the sender: "Unread Collapsed Has attachments Sanne ...".
    const at = sender?.text ? raw.label.indexOf(sender.text) : -1
    const states = at > 0 ? raw.label.slice(0, at) : raw.label.slice(0, 24)
    unread = new RegExp(`(^|\\s)(${UNREAD})(\\s|,|$)`, 'i').test(states) || !!subject?.bold
  }
  const starred = starredBy(raw.buttons ?? [])
  const dateText = tidy(raw.date ?? (date ? date.title || date.text : ''))
  return {
    key: raw.key,
    from: tidy(raw.from ?? shownFrom),
    subject: tidy(raw.subject ?? subject?.text ?? ''),
    snippet: tidy(raw.snippet ?? rest.map((leaf) => leaf.text).join(' ')).slice(0, 500),
    date_text: dateText,
    date: parseMailDate(dateText, lang, now),
    unread,
    ...(starred !== undefined && { starred }),
  }
}

const says = (patterns: RegExp[], notices: Notices): boolean =>
  [...notices.live, ...(notices.composing ? [] : [notices.text])].some((text) =>
    patterns.some((pattern) => pattern.test(text)),
  )

export const saysSent = (notices: Notices): boolean => says(SENT, notices)
export const saysSaved = (notices: Notices): boolean => says(SAVED, notices)

const lines = (text: string): string[] =>
  text
    .replace(/\u00a0/g, ' ')
    .split(/\r?\n/)
    .map(tidy)
    .filter(Boolean)

/** Whether the text is in the body line by line; blank lines and a signature do not matter. */
export function bodyHas(body: string, text: string): boolean {
  const wanted = lines(text)
  const shown = lines(body)
  if (wanted.length === 0) return true
  return shown.some((_, at) => wanted.every((line, i) => shown[at + i] === line))
}

/** The same for a text with formatting, where the page shows its lines in its own way. */
export function bodyHolds(body: string, words: string): boolean {
  const bare = (value: string): string => value.replace(/[\s\u200b\ufeff]+/g, '').toLowerCase()
  return bare(body).includes(bare(words))
}

/**
 * Whether there is a signature under the text. Below an answer is the old mail as well, so there it
 * can only be told when the page shows where that starts.
 */
export function signatureIn(
  page: ComposeFacts,
  text: string,
  answer: boolean,
): 'page' | 'none' | 'unknown' {
  if (page.signed) return 'page'
  const bare = (value: string): string => value.replace(/[\s\u200b\ufeff]+/g, '')
  const more = (value: string): boolean => bare(value).replace(bare(text), '') !== ''
  if (!answer) return more(page.body) ? 'page' : 'none'
  if (typeof page.own === 'string') return more(page.own) ? 'page' : 'none'
  return more(page.body) ? 'unknown' : 'none'
}

/**
 * What to put below a text to have the signature there. Whoever wrote the text may have written its
 * first lines already, such as "Kind regards,".
 */
export function signatureAfter(text: string, signature: string): string {
  const own = text.trimEnd()
  const lines = signature.trim().split('\n')
  for (let n = lines.length; n > 0; n -= 1) {
    const start = lines.slice(0, n).join('\n').trim()
    if (!start || (own !== start && !own.endsWith(`\n${start}`))) continue
    return n === lines.length ? '' : `\n${lines.slice(n).join('\n')}`
  }
  return `\n\n${lines.join('\n')}`
}

/** All text in a signature with formatting, in its order. */
export const nodeWords = (nodes: MailWebNode[]): string =>
  nodes
    .map((node) => (typeof node === 'string' ? node : nodeWords(node.slice(2) as MailWebNode[])))
    .join('')

/** What stands in a text for a picture. */
export const pictureLine = (name: string): string => `[image: ${name}]`

const bareText = (value: string): string => value.replace(/[\s\u200b\ufeff]+/g, '').toLowerCase()

/** The signature that the page put in a mail in which nothing was written yet. */
export interface PageSign {
  text: string
  pictures: number
  /** False below an answer when nothing says where the old mail starts: then this is all there is. */
  sure: boolean
}

/** Whether the signature of the page is the one that the person saw. */
export function sameSign(
  page: PageSign,
  formatted: MailWebNode[],
  pictures: { name: string }[],
): boolean {
  const words = pictures.reduce(
    (left, { name }) => left.replace(pictureLine(name), ''),
    nodeWords(formatted),
  )
  const [shown, wanted] = [bareText(page.text), bareText(words)]
  if (!page.sure) return !!wanted && shown.startsWith(wanted)
  return shown === wanted && page.pictures === pictures.length
}

type Mail = NonNullable<MailWebJob['mail']>

function missingPeople(field: FieldFact, wanted: { email: string }[]): boolean {
  if (wanted.length === 0) return field.people > 0 || field.emails.length > 0
  const seen = new Set(field.emails.map((email) => email.toLowerCase()))
  const asked = new Set(wanted.map(({ email }) => email.toLowerCase()))
  // Names without addresses: then at least the number of people has to be right.
  if (seen.size === 0) return field.people !== asked.size
  // Someone who was not asked for is as wrong as someone who is missing.
  if ([...seen].some((email) => !asked.has(email))) return true
  // A colleague can show with only a name beside others with their address.
  return seen.size !== asked.size && field.people !== asked.size
}

/** Whether an answer that the page addressed goes to these people, whichever field they are in. */
export function goesTo(page: ComposeFacts, mail: Pick<Mail, 'to' | 'cc' | 'bcc'>): boolean {
  if (missingPeople(page.bcc, mail.bcc)) return false
  const fields = [page.to, page.cc]
  // One field with only names in it would be missed beside another one with addresses.
  if (fields.some((f) => f.people > f.emails.length) && fields.some((f) => f.emails.length > 0)) {
    return !missingPeople(page.to, mail.to) && !missingPeople(page.cc, mail.cc)
  }
  const both = {
    found: true,
    emails: fields.flatMap((f) => f.emails),
    people: page.to.people + page.cc.people,
  }
  return !missingPeople(both, [...mail.to, ...mail.cc])
}

/** The mail to look for in the folder with sent mail. */
export interface Wanted {
  /** The conversation that it answers. */
  key?: string
  subject: string
  /** Its first words. */
  text: string
  /** When Send was pressed. */
  since: number
  /** The dates of what was in that folder before, by key. Not known for an answer. */
  before?: ReadonlyMap<string, number>
}

const minuteOf = (time: number): number => Math.floor(time / 60_000)

/**
 * Whether the mail is among the newest of the sent mail. This decides that a mail went out, so when
 * it could be another one the answer is no.
 */
export function isSentIn(
  rows: Pick<MailRow, 'key' | 'subject' | 'snippet' | 'date'>[],
  { key, subject, text, since, before }: Wanted,
): boolean {
  const bare = (value: string): string => value.replace(/[\s\u200b\ufeff]+/g, '').toLowerCase()
  const words = bare(text).slice(0, 24)
  const starts = (row: { snippet: string }): boolean =>
    !!words && bare(row.snippet).startsWith(words)
  // What comes up at the end of the list is old mail that was not in view before.
  const known = before ? rows.map((row) => before.has(row.key)) : []
  const lastKnown = known.lastIndexOf(true)
  return rows.some((row, i) => {
    if (key !== undefined) {
      if (row.key !== key) return false
    } else if (subject ? !tidy(row.subject).endsWith(tidy(subject)) : !starts(row)) return false
    // The page can keep its rows in another order than it shows them, so one below is looked at too.
    if (before && !known[i] && (before.size === 0 || i < lastKnown)) return true
    // The same conversation was there already: then only its time and words say that it is this one.
    if (before && minuteOf(row.date) <= minuteOf(before.get(row.key) ?? 0)) return false
    return minuteOf(row.date) >= minuteOf(since) && starts(row)
  })
}

/** What on the page is not yet as asked. Nothing is sent while this is not empty. */
export function notAsAsked(
  page: ComposeFacts,
  mail: Mail,
): ('to' | 'cc' | 'bcc' | 'subject' | 'body')[] {
  const wrong: ('to' | 'cc' | 'bcc' | 'subject' | 'body')[] = []
  for (const kind of ['to', 'cc', 'bcc'] as const) {
    if (missingPeople(page[kind], mail[kind])) wrong.push(kind)
  }
  if (tidy(page.subject ?? '') !== tidy(mail.subject)) wrong.push('subject')
  if (!bodyHas(page.body, mail.text)) wrong.push('body')
  return wrong
}
