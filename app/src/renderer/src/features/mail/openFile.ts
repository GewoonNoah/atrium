import { getClient } from '@/api/session'
import { downloadBlob, readerName } from '@/lib/files'
import { isWebVersion } from '@/lib/web'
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
