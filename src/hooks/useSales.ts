import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { EntityId, Sale } from '@/lib/types'

export function useSales() {
  const [sales, setSales] = useState<Sale[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    const data = await api.get<Sale[]>('/sales')
    setSales(data)
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])
  return { sales, loading, refresh }
}

export interface CartItem {
  product_id: number
  name: string
  sku: string
  quantity: number
  unit_price: number
  discount_amount: number
  stock: number
}

export interface PaymentInput {
  method: 'cash' | 'mpesa' | 'credit' | 'bank'
  amount: number
  reference?: string
}

/**
 * Completes a sale through the transactional server endpoint.
 * Totals are recomputed on the server from authoritative prices.
 */
export async function completeSale(opts: {
  branchId: EntityId | null
  customerId: number | null
  items: CartItem[]
  payments: PaymentInput[]
  discountTotal: number
  idempotencyKey: string
  requirePaid?: boolean
}): Promise<number> {
  const { saleId } = await api.post<{ saleId: number }>('/sales/checkout', {
    branchId: opts.branchId,
    customerId: opts.customerId,
    items: opts.items.map((i) => ({
      product_id: i.product_id,
      quantity: i.quantity,
      discount_amount: i.discount_amount,
    })),
    payments: opts.payments.map((p) => ({
      method: p.method, amount: p.amount, reference: p.reference ?? null,
    })),
    discountTotal: opts.discountTotal,
    idempotencyKey: opts.idempotencyKey,
    ...(opts.requirePaid ? { paymentStatus: 'paid' } : {}),
  })
  return saleId
}

export async function fetchSaleDetail(saleId: number) {
  return api.get<{ sale: Record<string, unknown>; items: Record<string, unknown>[]; payments: Record<string, unknown>[] }>(`/sales/${saleId}`)
}
