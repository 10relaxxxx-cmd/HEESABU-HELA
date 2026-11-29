import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { EntityId, InventoryMovement, Product } from '@/lib/types'

export function useInventoryMovements(productId?: number) {
  const [movements, setMovements] = useState<InventoryMovement[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    const qs = productId ? `?productId=${productId}` : ''
    const data = await api.get<InventoryMovement[]>(`/inventory/movements${qs}`)
    setMovements(data)
    setLoading(false)
  }, [productId])

  useEffect(() => { refresh() }, [refresh])
  return { movements, loading, refresh }
}

export function useLowStock() {
  const [lowStock, setLowStock] = useState<Product[]>([])

  useEffect(() => {
    api.get<Product[]>('/products').then((data) => {
      setLowStock(data.filter((p) => p.is_active && Number(p.stock_quantity) <= Number(p.min_stock_level)))
    }).catch(() => {})
  }, [])

  return lowStock
}

/**
 * Adjusts stock through the server-side ledger endpoint.
 * The client never writes stock quantities directly.
 */
export async function adjustStock(opts: {
  branchId: EntityId | null
  productId: number
  movementType: 'initial' | 'received' | 'damaged' | 'adjustment' | 'correction' | 'returned'
  quantity: number
  notes?: string
}): Promise<number> {
  const { newQuantity } = await api.post<{ newQuantity: number }>('/inventory/adjust', {
    branchId: opts.branchId,
    productId: opts.productId,
    movementType: opts.movementType,
    quantity: opts.quantity,
    notes: opts.notes ?? null,
  })
  return Number(newQuantity)
}
