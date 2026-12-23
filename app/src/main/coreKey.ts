import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import { writeJson } from './jsonFile'
import { canEncrypt, decryptText, encryptText } from './secrets'
import { FileKey } from './util/fileKey'

/** A keyring that asks for its password must not keep the chats waiting. */
const WAIT_MS = 10_000

/**
 * The key for the core, on Linux only. Windows seals the sign-in itself (DPAPI). On macOS the
 * keychain would ask for permission again after every update, because the app is not signed
 * with a certificate of Apple.
 */
export function coreKey(onLate: () => void): () => Promise<string | null> {
  if (process.platform !== 'linux') return () => Promise.resolve(null)
  const file = join(app.getPath('userData'), 'core-key.json')
  const key = new FileKey({
    read: async () => {
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      const { sealed } = JSON.parse(text) as { sealed?: unknown }
      if (typeof sealed !== 'string') throw new Error('core-key.json is damaged')
      return sealed
    },
    write: (sealed) => writeJson(file, { sealed }),
    canEncrypt,
    encrypt: encryptText,
    decrypt: decryptText,
    random: () => randomBytes(32).toString('base64'),
    onLate,
    waitMs: WAIT_MS,
  })
  return () => key.get()
}
