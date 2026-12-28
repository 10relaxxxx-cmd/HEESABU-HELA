import { useEffect, useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, Field, Input, Select, Textarea, EmptyState, Skeleton, Badge } from '@/components/ui'
import { useProducts } from '@/hooks/useProducts'
import { useAppStore } from '@/store/appStore'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import { formatDateTime } from '@/lib/format'

interface Transfer {
  id: number
  product_name: string
  sku: string
  from_branch_name: string
  to_branch_name: string
  quantity: number
  notes: string | null
  created_at: string
}

export function TransfersPage() {
  const toast = useToast()
  const branches = useAppStore((s) => s.branches)
  const activeBranchId = useAppStore((s) => s.activeBranchId)
  const { products, loading: productsLoading } = useProducts()

  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({
    productId: '',
    fromBranchId: activeBranchId ? String(activeBranchId) : '',
    toBranchId: '',
    quantity: '',
    notes: '',
  })

  async function load() {
    try {
      setTransfers(await api.get<Transfer[]>('/inventory/transfers'))
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not load transfers')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!form.fromBranchId && activeBranchId) setForm((f) => ({ ...f, fromBranchId: String(activeBranchId) }))
  }, [activeBranchId, form.fromBranchId])

  async function submit() {
    const qty = Number(form.quantity)
    if (!form.productId) return toast('error', 'Select a product.')
    if (!form.fromBranchId || !form.toBranchId) return toast('error', 'Select both branches.')
    if (Number(form.fromBranchId) === Number(form.toBranchId)) return toast('error', 'Source and destination must differ.')
    if (!Number.isInteger(qty) || qty <= 0) return toast('error', 'Quantity must be a positive whole number.')

    setBusy(true)
    try {
      await api.post('/inventory/transfer', {
        productId: Number(form.productId),
        fromBranchId: Number(form.fromBranchId),
        toBranchId: Number(form.toBranchId),
        quantity: qty,
        notes: form.notes || undefined,
      })
      toast('success', 'Stock transferred.')
      setForm((f) => ({ ...f, quantity: '', notes: '' }))
      load()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Transfer failed')
    } finally {
      setBusy(false)
    }
  }

  const activeProducts = products.filter((p) => p.is_active)

  return (
    <div>
      <PageHeader
        title="Stock Transfers"
        subtitle="Move stock between branches. Both sides are ledgered atomically — totals never change."
        action={<Badge value="adjustment" />}
      />

      <div className="grid lg:grid-cols-3 gap-5 items-start">
        {/* Transfer form */}
        <Card>
          <CardHeader title="New transfer" />
          <div className="p-5 space-y-4">
            <Field label="Product">
              <Select value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })} disabled={productsLoading}>
                <option value="">{productsLoading ? 'Loading products…' : 'Select a product'}</option>
                {activeProducts.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.sku}) — stock {Number(p.stock_quantity)}</option>
                ))}
              </Select>
            </Field>

            <div className="grid grid-cols-[1fr_auto_1fr] gap-2 items-end">
              <Field label="From branch">
                <Select value={form.fromBranchId} onChange={(e) => setForm({ ...form, fromBranchId: e.target.value })}>
                  <option value="">Select</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
              <div className="h-10 flex items-center justify-center text-brand-600">
                <ArrowRightLeft size={18} />
              </div>
              <Field label="To branch">
                <Select value={form.toBranchId} onChange={(e) => setForm({ ...form, toBranchId: e.target.value })}>
                  <option value="">Select</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
            </div>

            <Field label="Quantity">
              <Input type="number" min={1} step={1} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} placeholder="e.g. 10" />
            </Field>
            <Field label="Notes (optional)">
              <Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Reason, reference number…" />
            </Field>

            <Button className="w-full" onClick={submit} disabled={busy}>
              {busy ? 'Transferring…' : 'Transfer stock'}
            </Button>
            <p className="text-xs text-ink-500 leading-relaxed">
              Transfers require sufficient stock at the source branch and are recorded in the inventory ledger for both branches.
            </p>
          </div>
        </Card>

        {/* History */}
        <Card className="lg:col-span-2">
          <CardHeader title="Transfer history" />
          {loading ? (
            <div className="p-5 space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : transfers.length === 0 ? (
            <EmptyState
              title="No transfers yet"
              message="When you move stock between branches, every transfer will be listed here with its full audit trail."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-max text-sm">
                <thead>
                  <tr className="text-left text-ink-500 border-b border-border bg-ink-50/50">
                    <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Product</th>
                    <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Route</th>
                    <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide text-right">Qty</th>
                    <th className="px-5 py-3 font-semibold text-xs uppercase tracking-wide">Date</th>
                  </tr>
                </thead>
                <tbody>
                  {transfers.map((t) => (
                    <tr key={t.id} className="border-b border-border last:border-0 hover:bg-ink-50/60 transition">
                      <td className="px-5 py-3.5">
                        <p className="font-semibold text-ink-900">{t.product_name}</p>
                        <p className="text-xs text-ink-400">{t.sku}</p>
                      </td>
                      <td className="px-5 py-3.5">
                        <span className="inline-flex items-center gap-1.5 text-ink-700">
                          {t.from_branch_name}
                          <ArrowRightLeft size={13} className="text-brand-600" />
                          {t.to_branch_name}
                        </span>
                        {t.notes && <p className="text-xs text-ink-400 mt-0.5">{t.notes}</p>}
                      </td>
                      <td className="px-5 py-3.5 text-right font-bold text-ink-900">{t.quantity}</td>
                      <td className="px-5 py-3.5 text-ink-500 whitespace-nowrap">{formatDateTime(t.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  )
}
