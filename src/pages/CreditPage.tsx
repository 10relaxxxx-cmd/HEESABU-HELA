import { useMemo } from 'react'
import { HandCoins, Download } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, EmptyState, Skeleton } from '@/components/ui'
import { useCustomers } from '@/hooks/useCustomers'
import { formatKES, formatDate, toCSV, downloadFile } from '@/lib/format'

export function CreditPage() {
  const { customers, loading } = useCustomers()

  const debtors = useMemo(
    () => customers.filter((c) => Number(c.outstanding_balance) > 0).sort((a, b) => Number(b.outstanding_balance) - Number(a.outstanding_balance)),
    [customers]
  )
  const totalOutstanding = debtors.reduce((s, c) => s + Number(c.outstanding_balance), 0)
  const totalLimits = debtors.reduce((s, c) => s + Number(c.credit_limit), 0)

  function exportCSV() {
    downloadFile('customer-credit.csv', toCSV(debtors.map((c) => ({
      Customer: c.name, Phone: c.phone ?? '', 'Credit Limit': c.credit_limit,
      'Outstanding Balance': c.outstanding_balance, 'Total Purchases': c.total_purchases, 'Last Purchase': c.last_purchase_at ?? '',
    }))))
  }

  return (
    <div>
      <PageHeader title="Customer Credit" subtitle="Track money owed by customers and follow up on repayments." action={<Button variant="secondary" onClick={exportCSV}><Download size={16} /> Export</Button>} />

      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <Card className="p-5">
          <p className="text-sm text-ink-500 flex items-center gap-1"><HandCoins size={14} /> Total outstanding</p>
          <p className="text-2xl font-bold text-red-600 mt-1">{formatKES(totalOutstanding)}</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-ink-500">Customers owing</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{debtors.length}</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-ink-500">Credit limits extended</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{formatKES(totalLimits)}</p>
        </Card>
      </div>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : debtors.length === 0 ? (
        <Card><EmptyState title="No outstanding credit" message="When customers buy on credit in the POS, their balances will appear here." /></Card>
      ) : (
        <Card>
          <CardHeader title="Outstanding balances" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Customer</th>
                  <th className="px-5 py-3 font-medium">Phone</th>
                  <th className="px-5 py-3 font-medium text-right">Credit limit</th>
                  <th className="px-5 py-3 font-medium text-right">Outstanding</th>
                  <th className="px-5 py-3 font-medium text-right">Utilisation</th>
                  <th className="px-5 py-3 font-medium">Last purchase</th>
                </tr>
              </thead>
              <tbody>
                {debtors.map((c) => {
                  const pct = Number(c.credit_limit) > 0 ? Math.min(100, (Number(c.outstanding_balance) / Number(c.credit_limit)) * 100) : 0
                  return (
                    <tr key={c.id} className="border-b border-border last:border-0 hover:bg-surface">
                      <td className="px-5 py-3 font-medium text-ink-900">{c.name}</td>
                      <td className="px-5 py-3 text-ink-500">{c.phone ?? '—'}</td>
                      <td className="px-5 py-3 text-right">{formatKES(c.credit_limit)}</td>
                      <td className="px-5 py-3 text-right font-semibold text-red-600">{formatKES(c.outstanding_balance)}</td>
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2 justify-end">
                          <div className="w-24 h-2 bg-gray-200 rounded-full overflow-hidden">
                            <div className={`h-full ${pct > 80 ? 'bg-red-600' : pct > 50 ? 'bg-amber-500' : 'bg-brand-500'}`} style={{ width: `${pct}%` }} />
                          </div>
                          <span className="text-xs text-ink-500 w-10">{pct.toFixed(0)}%</span>
                        </div>
                      </td>
                      <td className="px-5 py-3 text-ink-500">{formatDate(c.last_purchase_at)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  )
}
