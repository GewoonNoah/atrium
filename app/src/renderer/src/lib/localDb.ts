/**
 * A small database in this browser for what is too large for localStorage. Best effort: when it
 * does not work, the answer is undefined.
 */
export function localDb(name: string, storeName: string) {
  return <T>(
    mode: IDBTransactionMode,
    act: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T | undefined> =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') return resolve(undefined)
      const open = indexedDB.open(name, 1)
      open.onupgradeneeded = () => open.result.createObjectStore(storeName)
      open.onerror = () => resolve(undefined)
      open.onsuccess = () => {
        const db = open.result
        const done = (value?: T): void => {
          db.close()
          resolve(value)
        }
        try {
          const transaction = db.transaction(storeName, mode)
          const request = act(transaction.objectStore(storeName))
          // Only when it is really stored: a full disk shows at the end.
          transaction.oncomplete = () => done(request.result)
          transaction.onabort = () => done()
        } catch {
          done()
        }
      }
    })
}
