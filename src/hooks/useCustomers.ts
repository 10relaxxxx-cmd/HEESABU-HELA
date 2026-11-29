import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api'
import type { Customer } from '@/lib/types'

export function useCustomers() {
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    setLoading(true)
    const data = await api.get<Customer[]>('/customers')
    setCustomers(data)
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])
  return { customers, loading, refresh }
}

export async function createCustomer(input: Partial<Customer>) {
  return api.post<Customer>('/customers', input)
}

export async function updateCustomer(id: number, input: Partial<Customer>) {
  await api.put(`/customers/${id}`, input)
}

export async function deleteCustomer(id: number) {
  await api.del(`/customers/${id}`)
}

export async function recordRepayment(customerId: number, amount: number, idempotencyKey: string, method = 'cash', reference?: string) {
  await api.post(`/customers/${customerId}/repay`, {
    amount,
    method,
    reference: reference ?? null,
    idempotencyKey,
  })
}
