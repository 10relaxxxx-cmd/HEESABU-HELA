// Stores only walk-in cash sale intents, never customer identities, payment references or credentials.
import type { EntityId } from './types'

export interface CashIntent {
  scope: string
  idempotencyKey: string
  branchId: EntityId
  createdAt: number
  items: { product_id: number; quantity: number; discount_amount: number }[]
  amount: number
  discountTotal: number
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('hela-cash-outbox-v1', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('pending', { keyPath: 'scope' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Offline storage is blocked.'))
  })
}
async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction('pending', mode)
      const request = action(tx.objectStore('pending'))
      tx.oncomplete = () => resolve(request.result)
      tx.onabort = () => reject(tx.error ?? request.error ?? new Error('Offline storage failed.'))
      tx.onerror = () => reject(tx.error ?? request.error)
    })
  } finally { db.close() }
}
export const readCashIntent = (scope: string) => run<CashIntent | undefined>('readonly', store => store.get(scope))
// add (not put) protects against replacing an unresolved sale from another tab.
export const saveCashIntent = (intent: CashIntent) => run('readwrite', store => store.add(intent))
export async function removeCashIntent(intent: CashIntent) {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite')
      const store = tx.objectStore('pending')
      const read = store.get(intent.scope)
      read.onsuccess = () => {
        if (read.result?.idempotencyKey === intent.idempotencyKey) store.delete(intent.scope)
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      tx.onerror = () => reject(tx.error)
    })
  } finally { db.close() }
}
