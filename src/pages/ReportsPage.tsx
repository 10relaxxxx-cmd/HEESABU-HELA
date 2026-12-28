import { useEffect, useMemo, useState } from 'react'
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LineChart, Line } from 'recharts'
import { Download, Info } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, Input, Select, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { formatKES, toCSV, downloadFile } from '@/lib/format'

interface ReportData {
  pnl: { revenue: number; cogs: number; grossProfit: number; expenses: number; netProfit: number }
  daily: { date: string; revenue: number; profit: number }[]
  productPerf: { name: string; qty: number; revenue: number; profit: number }[]
  slowMovers: { name: string; stock: number; sold: number }[]
  inventoryVal: number
  creditTotal: number
  supplierSpend: number
}

export function ReportsPage() {
  const [from, setFrom] = useState(new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10))
  const [branchFilter, setBranchFilter] = useState<number | ''>('')
  const branches = useAppStore((s) => s.branches)
  const [loading, setLoading] = useState(true)
  const [data, setData] = useState<ReportData | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const branchQ = branchFilter ? `&branchId=${branchFilter}` : ''
    api.get<ReportData>(`/reports?from=${from}&to=${to}${branchQ}`)
      .then((d) => { if (!cancelled) { setData(d); setLoading(false) } })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [from, to, branchFilter])

  const pnl = data?.pnl ?? { revenue: 0, cogs: 0, grossProfit: 0, expenses: 0, netProfit: 0 }
  const pnlRows = useMemo(() => [
    { label: 'Revenue', value: pnl.revenue },
    { label: 'Cost of goods sold', value: -pnl.cogs },
    { label: 'Gross profit', value: pnl.grossProfit, bold: true },
    { label: 'Operating expenses', value: -pnl.expenses },
    { label: 'Net profit', value: pnl.netProfit, bold: true },
  ], [pnl])

  function exportPnl() {
    downloadFile('profit-loss.csv', toCSV(pnlRows.map((r) => ({ Item: r.label, Amount: r.value }))))
  }
  function exportProducts() {
    downloadFile('product-performance.csv', toCSV((data?.productPerf ?? []).map((p) => ({ Product: p.name, 'Qty Sold': p.qty, Revenue: p.revenue, Profit: p.profit }))))
  }

  return (
    <div>
      <PageHeader title="Reports & Analytics" subtitle="Revenue, profit and product performance — calculated from real transaction records." />

      <Card className="mb-6 p-4 flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="block text-ink-500 mb-1">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-sm"><span className="block text-ink-500 mb-1">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <label className="text-sm"><span className="block text-ink-500 mb-1">Branch</span>
          <Select value={branchFilter === '' ? '' : String(branchFilter)} onChange={(e) => setBranchFilter(e.target.value ? Number(e.target.value) : '')} className="bg-white">
            <option value="">All branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </label>
        <div className="flex gap-2 ml-auto">
          <Button variant="secondary" onClick={exportPnl}><Download size={16} /> P&L CSV</Button>
          <Button variant="secondary" onClick={exportProducts}><Download size={16} /> Products CSV</Button>
        </div>
      </Card>

      {loading || !data ? (
        <div className="space-y-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-40" />)}</div>
      ) : (
        <>
          <div className="grid lg:grid-cols-2 gap-4 mb-6">
            <Card>
              <CardHeader title="Profit & Loss" />
              <div className="min-w-0 p-5 space-y-2">
                {pnlRows.map((r) => (
                  <div key={r.label} className={`flex justify-between text-sm ${r.bold ? 'font-bold text-ink-900 border-t border-border pt-2' : 'text-ink-700'}`}>
                    <span>{r.label}</span>
                    <span className={r.value < 0 ? 'text-red-600' : ''}>{formatKES(r.value)}</span>
                  </div>
                ))}
                <p className="text-xs text-ink-500 flex items-start gap-1 pt-3">
                  <Info size={14} className="shrink-0 mt-0.5" />
                  Gross profit uses the cost price recorded on each sale line at the time of sale. Revenue is never presented as profit.
                </p>
              </div>
            </Card>

            <Card>
              <CardHeader title="Daily revenue" />
              <div className="p-4 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.daily}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => `KSh ${Math.round(v / 1000)}k`} />
                    <Tooltip formatter={(v) => [formatKES(Number(v)), 'Revenue']} />
                    <Line type="monotone" dataKey="revenue" stroke="#1a8a12" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Card>
          </div>

          <div className="grid lg:grid-cols-2 gap-4 mb-6">
            <Card>
              <CardHeader title="Top products by revenue" />
              <div className="p-4 h-72">
                {data.productPerf.length === 0 ? <EmptyState title="No product sales" message="Sales in this period will populate this chart." /> : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.productPerf} layout="vertical">
                      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
                      <XAxis type="number" tick={{ fontSize: 11 }} tickFormatter={(v: number) => `KSh ${Math.round(v / 1000)}k`} />
                      <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => [formatKES(Number(v)), 'Revenue']} />
                      <Bar dataKey="revenue" fill="#1a8a12" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </Card>

            <Card>
              <CardHeader title="Slow-moving products" />
              <div className="p-4">
                {data.slowMovers.length === 0 ? <EmptyState title="No products" message="Add products to see movement analysis." /> : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[24rem] text-sm">
                      <thead><tr className="text-left text-ink-500 border-b border-border"><th className="py-2 font-medium">Product</th><th className="py-2 font-medium text-right">Sold (period)</th><th className="py-2 font-medium text-right">In stock</th></tr></thead>
                      <tbody>
                        {data.slowMovers.map((s) => (
                          <tr key={s.name} className="border-b border-border last:border-0">
                            <td className="py-2 font-medium">{s.name}</td>
                            <td className="py-2 text-right">{s.sold}</td>
                            <td className="py-2 text-right">{s.stock.toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </Card>
          </div>

          <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-3 gap-4">
            <Card className="p-5">
              <p className="text-sm text-ink-500">Inventory valuation (at cost)</p>
              <p className="text-2xl font-bold text-ink-900 mt-1">{formatKES(data.inventoryVal)}</p>
            </Card>
            <Card className="p-5">
              <p className="text-sm text-ink-500">Customer credit outstanding</p>
              <p className="text-2xl font-bold text-ink-900 mt-1">{formatKES(data.creditTotal)}</p>
            </Card>
            <Card className="p-5">
              <p className="text-sm text-ink-500">Supplier purchases (period)</p>
              <p className="text-2xl font-bold text-ink-900 mt-1">{formatKES(data.supplierSpend)}</p>
            </Card>
          </div>
        </>
      )}
    </div>
  )
}
