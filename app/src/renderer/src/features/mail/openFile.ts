import { getClient } from '@/api/session'
import { downloadBlob, fileName, readerName } from '@/lib/files'
import { isWebVersion } from '@/lib/web'
import { zipOf, type ZipFile } from '@/lib/zip'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'
import { isPdf } from '../viewer/pdf'

/** The pictures that a browser shows by itself. */
export const PREVIEW = /^image\/(png|jpeg|gif|webp|bmp|avif)$/
/** Larger pictures only load when someone asks for them. */
export const MAX_PREVIEW = 4 * 1024 * 1024

interface File {
  part: string
  name: string
  type: string
  size?: number
}

export async function saveMailFile(message: string, f: File): Promise<void> {
  try {
    downloadBlob(await getClient().mail.file(message, f.part), f.name || 'file')
  } catch (error) {
    useStore.getState().showToast(errorMessage(error, 'Could not get this file'), { tone: 'error' })
  }
}

/** All files of a mail in one zip, so that the computer asks only once where to put them. */
export async function saveMailFiles(message: string, title: string, files: File[]): Promise<void> {
  try {
    const got: ZipFile[] = []
    // One by one: a web mailbox gets each from its page.
    for (const f of files) {
      const blob = await getClient().mail.file(message, f.part)
      got.push({ name: f.name || 'file', data: new Uint8Array(await blob.arrayBuffer()) })
    }
    downloadBlob(zipOf(got), fileName(title || 'mail', 'zip'))
  } catch (error) {
    useStore
      .getState()
      .showToast(errorMessage(error, 'Could not get these files'), { tone: 'error' })
  }
}

/** The name to show a document with, or null when it cannot be shown here. */
function documentName(f: File): string | null {
  const name = readerName(f.name || 'file', f.name, f.type)
  return name && (isPdf(name) || isWebVersion || window.atrium?.showFile) ? name : null
}

/** Whether a click shows a file in Atrium. Otherwise it is downloaded. */
export const canShow = (f: File): boolean => PREVIEW.test(f.type) || !!documentName(f)

/** Shows a picture or a document here; anything else is downloaded. */
export async function openMailFile(message: string, f: File): Promise<void> {
  const { openDialog } = useStore.getState()
  const url = getClient().mail.fileUrl(message, f.part)
  const save = (): void => void saveMailFile(message, f)
  if (PREVIEW.test(f.type))
    return openDialog({ type: 'mail-picture', url, name: f.name || 'Picture', save })
  const name = documentName(f)
  if (!name) return saveMailFile(message, f)
  openDialog({
    type: 'mail-document',
    url,
    load: () => getClient().mail.file(message, f.part),
    name,
    size: f.size,
    save,
  })
}
