import type { Attachment } from '@/api/types'
import { formatFileSize } from '@/lib/time'
import { formatDuration } from './format'

/** What the badge of a file says, and the family that gives it a colour. */
export interface FileType {
  label: string
  tone: 'pdf' | 'doc' | 'xls' | 'ppt' | 'zip' | 'other'
}

type Named = Pick<Attachment, 'name' | 'mime'>

const FAMILIES: [FileType, RegExp, RegExp][] = [
  [{ label: 'PDF', tone: 'pdf' }, /^pdf$/, /^application\/pdf$/],
  [{ label: 'DOC', tone: 'doc' }, /^(docx?|docm|dotx|odt|rtf)$/, /msword|wordprocessing|\.text$/],
  [{ label: 'XLS', tone: 'xls' }, /^(xlsx?|xlsm|ods)$/, /ms-excel|spreadsheet/],
  [{ label: 'CSV', tone: 'xls' }, /^(csv|tsv)$/, /^text\/(csv|tab-separated-values)$/],
  [{ label: 'PPT', tone: 'ppt' }, /^(pptx?|pps|ppsx|odp)$/, /ms-powerpoint|presentation/],
  [{ label: 'ZIP', tone: 'zip' }, /^(zip|rar|7z|gz|tgz|tar)$/, /zip|x-rar|x-7z|x-tar/],
  [{ label: 'TXT', tone: 'other' }, /^txt$/, /^text\/plain$/],
]

export const isHeic = (a: Named): boolean =>
  /^image\/hei[cf]/i.test(a.mime) || /\.hei[cf]$/i.test(a.name)

/** A moving sticker of WhatsApp: a drawing in JSON, which no <img> can show. */
export const isLottie = (a: Pick<Attachment, 'mime'>): boolean => a.mime.includes('lottie')

/** From the name, or from the type for a file without one. Null when neither says anything. */
export function fileType(a: Named): FileType | null {
  if (isHeic(a)) return { label: 'HEIC', tone: 'other' }
  const ext = /\.([a-z0-9]{1,5})$/i.exec(a.name)?.[1]?.toLowerCase()
  const known =
    FAMILIES.find(([, names]) => ext && names.test(ext)) ??
    (ext ? undefined : FAMILIES.find(([, , mimes]) => mimes.test(a.mime)))
  if (known) return known[0]
  return ext ? { label: ext.slice(0, 4).toUpperCase(), tone: 'other' } : null
}

/** How many characters at the end of a long name stay in view: its number, date and extension. */
const TAIL = 10

/** A long name in two parts, so that only the middle is cut off. */
export function splitName(name: string): [string, string] {
  // By characters, so an emoji is never split in half.
  const all = Array.from(name)
  if (all.length <= TAIL * 2) return [name, '']
  return [all.slice(0, -TAIL).join(''), all.slice(-TAIL).join('')]
}

/** The second line of a file: what it is, how long and how large. */
export function fileFacts(a: Attachment): string[] {
  const what = isHeic(a)
    ? 'iPhone photo (HEIC)'
    : a.kind === 'file'
      ? fileType(a)?.label
      : undefined
  const pages = !a.pages ? '' : a.pages === 1 ? '1 page' : `${a.pages} pages`
  return [
    what,
    pages,
    a.duration_ms ? formatDuration(a.duration_ms) : '',
    a.size ? formatFileSize(a.size) : '',
  ].filter((part): part is string => !!part)
}
