/** What the key needs from the keyring and the disk. */
export interface FileKeyDeps {
  /** What was kept before: the sealed key, null when there never was one. Throws when unreadable. */
  read: () => Promise<string | null>
  write: (sealed: string) => Promise<void>
  canEncrypt: () => Promise<boolean>
  encrypt: (text: string) => Promise<string>
  decrypt: (sealed: string) => Promise<string | null>
  random: () => string
  /** A key from before came after the time was up, because the keyring asked something. */
  onLate: () => void
  waitMs: number
}

/**
 * The key that seals the sign-in of the Atrium account on disk. The keyring of the desktop keeps
 * it. Null means that there is none now: the core then says that the sign-in is locked, or keeps
 * a new one the way it did before.
 */
export class FileKey {
  private key: string | null = null
  private asking: Promise<string | null> | null = null
  /** Made just now: nothing is sealed with it yet, so nobody has to hear that it came late. */
  private fresh = false
  private told = false

  constructor(private readonly deps: FileKeyDeps) {}

  /** Never throws, and never takes longer than the time it may take. */
  async get(): Promise<string | null> {
    if (this.key) return this.key
    // An answer that is still on its way is waited for again: the keyring asks only once.
    this.asking ??= this.ask().finally(() => (this.asking = null))
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), this.deps.waitMs)
    })
    const asking = this.asking
    const answer = await Promise.race([asking, late])
    clearTimeout(timer)
    if (answer !== 'late') return answer
    void asking.then((key) => key && !this.fresh && this.tellLate())
    return null
  }

  private tellLate(): void {
    if (this.told) return
    this.told = true
    this.deps.onLate()
  }

  private async ask(): Promise<string | null> {
    const { read, write, canEncrypt, encrypt, decrypt, random } = this.deps
    try {
      const kept = await read()
      if (!(await canEncrypt())) return null
      // A key that cannot be opened stays: the keyring can be another one today.
      if (kept !== null) return (this.key = await decrypt(kept))
      const key = random()
      const sealed = await encrypt(key)
      // Only a key that comes back may seal anything.
      if ((await decrypt(sealed)) !== key) return null
      await write(sealed)
      this.fresh = true
      return (this.key = key)
    } catch (error) {
      console.warn('No key for the Atrium sign-in:', error instanceof Error ? error.message : '')
      return null
    }
  }
}
