import { useEffect, useState } from 'react'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'

export interface DashboardStats {
  todaySales: number
  totalRevenue: number
  grossProfit: number
  totalProducts: number
  lowStockCount: number
  inventoryValue: number
  outstandingCredit: number
  totalExpenses: number
  recentSales: { id: number; receipt_number: string; total: number; sale_date: string; payment_status: string }[]
  bestSellers: { name: string; qty: number; revenue: number }[]
  dailySeries: { date: string; revenue: number; profit: number }[]
}

const empty: DashboardStats = {
  todaySales: 0, totalRevenue: 0, grossProfit: 0, totalProducts: 0, lowStockCount: 0,
  inventoryValue: 0, outstandingCredit: 0, totalExpenses: 0, recentSales: [], bestSellers: [], dailySeries: [],
}

export function useDashboard(range: 'today' | '7d' | '30d' = '7d') {
  const [stats, setStats] = useState<DashboardStats>(empty)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const activeBranchId = useAppStore((s) => s.activeBranchId)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(false)
    const branchQ = activeBranchId ? `&branchId=${activeBranchId}` : ''
    api.get<DashboardStats>(`/dashboard?range=${range}${branchQ}`)
      .then((data) => { if (!cancelled) { setStats(data); setLoading(false) } })
      .catch(() => { if (!cancelled) { setError(true); setLoading(false) } })
    return () => { cancelled = true }
  }, [range, activeBranchId, attempt])

  return { stats, loading, error, retry: () => setAttempt(a => a + 1) }
}
