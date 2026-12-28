import { useState } from 'react'
import { Link } from 'react-router-dom'
import {
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area,
} from 'recharts'
import {
  Banknote, TrendingUp, Package, AlertTriangle, Boxes, HandCoins, Wallet, ArrowRight,
  PlusCircle, ShoppingCart, PackagePlus,
} from 'lucide-react'
import { Card, CardHeader, StatCard, EmptyState, Skeleton, Button, Badge } from '@/components/ui'
import { useDashboard } from '@/hooks/useDashboard'
import { useAppStore, daysLeft } from '@/store/appStore'
import { formatKES, formatDateTime } from '@/lib/format'

type Range = 'today' | '7d' | '30d'

export function DashboardPage() {
  const [range, setRange] = useState<Range>('7d')
  const { stats, loading, error, retry } = useDashboard(range)
  const { business, subscription, plan } = useAppStore()
  const left = daysLeft(subscription)
  const isEmpty = !loading && !error && stats.totalProducts === 0 && stats.totalRevenue === 0
  const maxBest = Math.max(1, ...stats.bestSellers.map((b) => b.qty))

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
        <div>
          <h1 className="text-[24px] sm:text-[26px] leading-8 font-bold tracking-tight text-ink-900">Karibu, {business?.name ?? 'Business'}</h1>
          <p className="text-sm text-ink-500 mt-1">
            {subscription?.status === 'trial' && left !== null
              ? `Free trial — ${left} day${left === 1 ? '' : 's'} remaining on the ${plan?.name ?? ''} plan.`
              : 'Here is how your business is performing.'}
          </p>
        </div>
        <div className="flex gap-1.5 bg-white border border-border rounded-xl p-1 shadow-sm">
          {(['today', '7d', '30d'] as Range[]).map((r) => (
            <button
              key={r}
              onClick={() => setRange(r)}
              aria-pressed={range === r}
              className={`min-h-11 px-3.5 py-1.5 rounded-lg text-[13px] font-semibold transition-all sm:min-h-0 ${range === r ? 'bg-brand-600 text-white shadow-sm' : 'text-ink-600 hover:bg-ink-100'}`}
            >
              {r === 'today' ? 'Today' : r === '7d' ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      </div>

      {isEmpty && (
        <Card className="mb-6 p-6 border-brand-200 bg-gradient-to-br from-brand-50 to-white">
          <h3 className="font-bold text-ink-900 flex items-center gap-2"><PlusCircle size={19} className="text-brand-600" /> Get started in 3 steps</h3>
          <div className="grid sm:grid-cols-3 gap-4 mt-5">
            {[
              { n: '1', t: 'Add your products', d: 'Register products with prices and stock levels.', to: '/app/products', icon: PackagePlus },
              { n: '2', t: 'Record opening stock', d: 'Use stock adjustments to set initial quantities.', to: '/app/adjustments', icon: Boxes },
              { n: '3', t: 'Make your first sale', d: 'Open the Point of Sale and check out a customer.', to: '/app/pos', icon: ShoppingCart },
            ].map((s) => (
              <Link key={s.n} to={s.to} className="bg-white border border-border rounded-2xl p-5 hover:border-brand-300 hover:shadow-lift transition-all group">
                <div className="flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-full bg-brand-600 text-white flex items-center justify-center text-sm font-bold shadow-sm">{s.n}</span>
                  <s.icon size={19} className="text-brand-600" />
                </div>
                <p className="font-semibold text-ink-900 mt-3 group-hover:text-brand-700 transition">{s.t}</p>
                <p className="text-sm text-ink-500 mt-1 leading-relaxed">{s.d}</p>
              </Link>
            ))}
          </div>
        </Card>
      )}

      {error ? <Card className="p-6"><EmptyState title="Could not load your dashboard" message="Your sales figures are unavailable. Check your connection and try again." action={<Button onClick={retry}>Retry</Button>} /></Card> : loading ? (
        <div className="grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-32" />)}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 min-[360px]:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
            <StatCard label="Today's sales" value={formatKES(stats.todaySales)} icon={<Banknote size={21} />} spark={stats.dailySeries.map((d) => d.revenue)} />
            <StatCard label="Revenue (period)" value={formatKES(stats.totalRevenue)} icon={<TrendingUp size={21} />} tint="bg-sky-50 text-sky-600" spark={stats.dailySeries.map((d) => d.revenue)} />
            <StatCard label="Gross profit" value={formatKES(stats.grossProfit)} sub="Revenue minus cost of goods" icon={<TrendingUp size={21} />} tint="bg-violet-50 text-violet-600" />
            <StatCard label="Total products" value={String(stats.totalProducts)} icon={<Package size={21} />} tint="bg-teal-50 text-teal-600" />
            <StatCard label="Low-stock items" value={String(stats.lowStockCount)} sub={stats.lowStockCount ? 'Needs restocking' : 'All stocked'} icon={<AlertTriangle size={21} />} tint="bg-red-50 text-red-600" />
            <StatCard label="Inventory value" value={formatKES(stats.inventoryValue)} sub="At cost price" icon={<Boxes size={21} />} tint="bg-amber-50 text-amber-600" />
            <StatCard label="Outstanding credit" value={formatKES(stats.outstandingCredit)} icon={<HandCoins size={21} />} tint="bg-orange-50 text-orange-600" />
            <StatCard label="Expenses (period)" value={formatKES(stats.totalExpenses)} icon={<Wallet size={21} />} tint="bg-rose-50 text-rose-600" />
          </div>

          <div className="grid lg:grid-cols-3 gap-4 mb-6">
            <Card className="lg:col-span-2">
              <CardHeader title="Sales performance" action={<Link to="/app/reports" className="text-[13px] font-semibold text-brand-600 hover:text-brand-700 flex items-center gap-1">Full reports <ArrowRight size={14} /></Link>} />
              <div className="p-4 h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={stats.dailySeries} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id="revFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#239a60" stopOpacity={0.28} />
                        <stop offset="100%" stopColor="#239a60" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#eaecf0" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#98a2b3' }} tickFormatter={(d: string) => d.slice(5)} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#98a2b3' }} tickFormatter={(v: number) => `KSh ${Math.round(v / 1000)}k`} axisLine={false} tickLine={false} width={64} />
                    <Tooltip
                      formatter={(v) => [formatKES(Number(v)), 'Revenue']}
                      contentStyle={{ borderRadius: 12, border: '1px solid #eaecf0', boxShadow: '0 8px 24px rgba(16,24,40,0.12)', fontSize: 13 }}
                    />
                    <Area type="monotone" dataKey="revenue" stroke="#075e39" strokeWidth={2.5} fill="url(#revFill)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <CardHeader title="Best sellers" />
              <div className="p-5">
                {stats.bestSellers.length === 0 ? (
                  <p className="text-sm text-ink-500">No sales yet in this period.</p>
                ) : (
                  <ul className="space-y-4">
                    {stats.bestSellers.map((b, i) => (
                      <li key={b.name}>
                        <div className="flex items-center gap-3">
                          <span className={`w-6 h-6 rounded-lg text-[11px] font-bold flex items-center justify-center shrink-0 ${i === 0 ? 'bg-brand-600 text-white' : 'bg-ink-100 text-ink-600'}`}>{i + 1}</span>
                          <div className="flex-1 min-w-0">
                            <p className="text-[13px] font-semibold text-ink-900 truncate">{b.name}</p>
                            <p className="text-xs text-ink-500">{b.qty} sold</p>
                          </div>
                          <p className="text-[13px] font-bold text-ink-900">{formatKES(b.revenue)}</p>
                        </div>
                        <div className="mt-2 ml-9 h-1.5 bg-ink-100 rounded-full overflow-hidden">
                          <div className="h-full bg-brand-500 rounded-full" style={{ width: `${(b.qty / maxBest) * 100}%` }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title="Recent transactions" action={<Link to="/app/sales" className="text-[13px] font-semibold text-brand-600 hover:text-brand-700 flex items-center gap-1">View all <ArrowRight size={14} /></Link>} />
            {stats.recentSales.length === 0 ? (
              <EmptyState title="No transactions yet" message="Sales you process in the Point of Sale will appear here." action={<Link to="/app/pos"><Button>Open Point of Sale</Button></Link>} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-max text-sm">
                  <thead>
                    <tr className="text-left text-ink-500 border-b border-border bg-ink-50/50">
                      <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Receipt</th>
                      <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Date</th>
                      <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Status</th>
                      <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.recentSales.map((s) => (
                      <tr key={s.id} className="border-b border-border last:border-0 hover:bg-ink-50/60 transition">
                        <td className="px-5 py-3.5 font-semibold text-ink-900">{s.receipt_number}</td>
                        <td className="px-5 py-3.5 text-ink-500">{formatDateTime(s.sale_date)}</td>
                        <td className="px-5 py-3.5"><Badge value={s.payment_status} /></td>
                        <td className="px-5 py-3.5 text-right font-bold text-ink-900">{formatKES(s.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
