import { getClient } from '@/api/session'
import { bridgeError } from '@/lib/ai'
import { downloadBlob, readerName } from '@/lib/files'
import { isWebVersion } from '@/lib/web'
import { useStore } from '@/store'
import { errorMessage } from '../dialogs/kit'

/** The pictures that a browser shows by itself. */
export const PREVIEW = /^image\/(png|jpeg|gif|webp|bmp|avif)$/
/** Larger pictures only load when someone asks for them. */
export const MAX_PREVIEW = 4 * 1024 * 1024

interface File {
  part: string
  name: string
  type: string
}

export async function saveMailFile(message: string, f: File): Promise<void> {
  try {
    downloadBlob(await getClient().mail.file(message, f.part), f.name || 'file')
  } catch (error) {
    useStore.getState().showToast(errorMessage(error, 'Could not get this file'), { tone: 'error' })
  }
}

/** Whether a click shows a file in Atrium. Otherwise it is downloaded. */
export const canShow = (f: File): boolean =>
  PREVIEW.test(f.type) ||
  ((isWebVersion || !!window.atrium?.openFile) && !!readerName(f.name, f.name, f.type))

/** Shows a picture here and a document in the reader window; anything else is downloaded. */
export async function openMailFile(message: string, f: File): Promise<void> {
  const { openDialog, showToast } = useStore.getState()
  const url = getClient().mail.fileUrl(message, f.part)
  const save = (): void => void saveMailFile(message, f)
  if (PREVIEW.test(f.type))
    return openDialog({ type: 'mail-picture', url, name: f.name || 'Picture', save })
  const name = readerName(f.name || 'file', f.name, f.type)
  if (name && isWebVersion)
    return openDialog({
      type: 'mail-document',
      load: () => getClient().mail.file(message, f.part),
      name,
      save,
    })
  if (!name || !window.atrium?.openFile) return saveMailFile(message, f)
  try {
    await window.atrium.openFile({ url, name })
  } catch (error) {
    showToast(bridgeError(error, 'Could not open this file'), {
      tone: 'error',
      action: { label: 'Download', run: save },
    })
  }
}
