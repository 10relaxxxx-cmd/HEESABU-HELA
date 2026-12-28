import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Plus, Eye, Trash2 } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Field, Modal, Badge, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { useToast } from '@/components/Toast'
import { useProducts } from '@/hooks/useProducts'
import { formatKES, formatDate } from '@/lib/format'
import type { Purchase, Supplier } from '@/lib/types'

interface PurchaseItemInput { product_id: number | ''; quantity: number; cost_price: number }

export function PurchasesPage() {
  const activeBranchId = useAppStore((s) => s.activeBranchId)
  const toast = useToast()
  const { products } = useProducts()

  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [detail, setDetail] = useState<{
    purchase: Purchase
    items: { product_name: string; quantity: number; cost_price: number; line_total: number }[]
    reversals: { id: number; product_id: number; quantity: number; reversal_of_movement_id: number; notes: string; created_at: string }[]
  } | null>(null)
  const [confirmCancel, setConfirmCancel] = useState<Purchase | null>(null)
  const [cancelReason, setCancelReason] = useState('')

  const [form, setForm] = useState({
    supplier_id: '', purchase_reference: '', invoice_reference: '', received_date: new Date().toISOString().slice(0, 10),
  })
  const [items, setItems] = useState<PurchaseItemInput[]>([{ product_id: '', quantity: 1, cost_price: 0 }])

  const refresh = useCallback(async () => {
    setLoading(true)
    const [p, s] = await Promise.all([
      api.get<Purchase[]>('/purchases'),
      api.get<Supplier[]>('/suppliers'),
    ])
    setPurchases(p)
    setSuppliers(s)
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const total = items.reduce((sum, i) => sum + (Number(i.quantity) || 0) * (Number(i.cost_price) || 0), 0)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!form.purchase_reference.trim()) { toast('error', 'Enter a purchase reference.'); return }
    if (items.some((i) => !i.product_id || Number(i.quantity) <= 0)) { toast('error', 'Each item needs a product and a quantity above zero.'); return }
    setSaving(true)
    try {
      // The server records the purchase, receives stock into the ledger and
      // updates product cost prices — all in one transaction.
      await api.post('/purchases', {
        branch_id: activeBranchId,
        supplier_id: form.supplier_id ? Number(form.supplier_id) : null,
        purchase_reference: form.purchase_reference,
        invoice_reference: form.invoice_reference || null,
        received_date: form.received_date || null,
        items: items.map((i) => ({ product_id: Number(i.product_id), quantity: Number(i.quantity), cost_price: Number(i.cost_price) })),
      })
      toast('success', 'Purchase recorded and stock received.')
      setOpen(false)
      setItems([{ product_id: '', quantity: 1, cost_price: 0 }])
      setForm({ supplier_id: '', purchase_reference: '', invoice_reference: '', received_date: new Date().toISOString().slice(0, 10) })
      refresh()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not record purchase.')
    } finally { setSaving(false) }
  }

  async function view(p: Purchase) {
    const data = await api.get<{
      purchase: Purchase
      items: { product_name: string; quantity: number; cost_price: number; line_total: number }[]
      reversals: { id: number; product_id: number; quantity: number; reversal_of_movement_id: number; notes: string; created_at: string }[]
    }>(`/purchases/${p.id}`)
    setDetail(data)
  }

  async function cancelPurchase() {
    if (!confirmCancel) return
    if (!cancelReason.trim()) { toast('error', 'Enter a reason for cancellation.'); return }
    setCancelling(true)
    try {
      const result = await api.post<{ reversalReference: string }>(
        `/purchases/${confirmCancel.id}/cancel`,
        { reason: cancelReason.trim() }
      )
      toast('success', `Purchase cancelled. Stock reversal ${result.reversalReference} recorded.`)
      setConfirmCancel(null)
      setCancelReason('')
      refresh()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not cancel purchase.')
    } finally { setCancelling(false) }
  }

  return (
    <div>
      <PageHeader title="Purchases" subtitle="Record stock received from suppliers. Receiving a purchase increases inventory automatically." action={<Button onClick={() => setOpen(true)}><Plus size={16} /> New purchase</Button>} />

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : purchases.length === 0 ? (
        <Card><EmptyState title="No purchases yet" message="Record your first stock purchase to receive inventory." action={<Button onClick={() => setOpen(true)}><Plus size={16} /> New purchase</Button>} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Reference</th>
                  <th className="px-5 py-3 font-medium">Supplier</th>
                  <th className="px-5 py-3 font-medium">Received</th>
                  <th className="px-5 py-3 font-medium text-right">Total</th>
                  <th className="px-5 py-3 font-medium">Payment</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {purchases.map((p) => (
                  <tr key={p.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 font-medium text-ink-900">{p.purchase_reference}</td>
                    <td className="px-5 py-3 text-ink-500">{suppliers.find((s) => s.id === p.supplier_id)?.business_name ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500">{formatDate(p.received_date)}</td>
                    <td className="px-5 py-3 text-right font-medium">{formatKES(p.total_amount)}</td>
                    <td className="px-5 py-3"><Badge value={p.payment_status} /></td>
                    <td className="px-5 py-3"><Badge value={p.status} /></td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <button onClick={() => view(p)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="View"><Eye size={16} /></button>
                        {p.status !== 'cancelled' && (
                          <button onClick={() => { setConfirmCancel(p); setCancelReason('') }} className="p-1.5 rounded hover:bg-surface text-red-600" title="Cancel and reverse stock"><Trash2 size={16} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="New purchase" wide>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Supplier">
              <Select value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
                <option value="">No supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.business_name}</option>)}
              </Select>
            </Field>
            <Field label="Purchase reference"><Input required value={form.purchase_reference} onChange={(e) => setForm({ ...form, purchase_reference: e.target.value })} placeholder="e.g. PO-2026-001" /></Field>
            <Field label="Invoice reference (optional)"><Input value={form.invoice_reference} onChange={(e) => setForm({ ...form, invoice_reference: e.target.value })} /></Field>
            <Field label="Received date"><Input type="date" value={form.received_date} onChange={(e) => setForm({ ...form, received_date: e.target.value })} /></Field>
          </div>
          <p className="text-xs text-ink-500">Purchases are recorded as unpaid. Supplier payments cannot be recorded in this workflow yet.</p>

          <div>
            <p className="text-sm font-medium text-ink-700 mb-2">Items received</p>
            <div className="space-y-2">
              {items.map((item, i) => (
                <div key={i} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-6">
                    <Select value={item.product_id} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, product_id: e.target.value ? Number(e.target.value) : '' } : x))}>
                      <option value="">Select product…</option>
                      {products.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  </div>
                  <div className="col-span-2"><Input type="number" min="0.001" step="any" value={item.quantity} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, quantity: Number(e.target.value) } : x))} /></div>
                  <div className="col-span-3"><Input type="number" min="0" step="0.01" value={item.cost_price} onChange={(e) => setItems(items.map((x, j) => j === i ? { ...x, cost_price: Number(e.target.value) } : x))} placeholder="Cost per unit" /></div>
                  <div className="col-span-1">
                    <button type="button" onClick={() => setItems(items.filter((_, j) => j !== i))} className="p-2 text-red-600 hover:bg-red-50 rounded" disabled={items.length === 1}><Trash2 size={16} /></button>
                  </div>
                </div>
              ))}
            </div>
            <button type="button" onClick={() => setItems([...items, { product_id: '', quantity: 1, cost_price: 0 }])} className="text-sm text-brand-600 hover:underline mt-2">+ Add another item</button>
          </div>

          <div className="flex items-center justify-between border-t border-border pt-4">
            <p className="font-semibold">Total: {formatKES(total)}</p>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
              <Button disabled={saving}>{saving ? 'Saving…' : 'Record purchase & receive stock'}</Button>
            </div>
          </div>
        </form>
      </Modal>

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`Purchase ${detail?.purchase.purchase_reference ?? ''}`}>
        {detail && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <p><span className="text-ink-500">Supplier:</span> {suppliers.find((s) => s.id === detail.purchase.supplier_id)?.business_name ?? '—'}</p>
              <p><span className="text-ink-500">Received:</span> {formatDate(detail.purchase.received_date)}</p>
              <p><span className="text-ink-500">Invoice ref:</span> {detail.purchase.invoice_reference ?? '—'}</p>
              <p><span className="text-ink-500">Payment:</span> <Badge value={detail.purchase.payment_status} /></p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[28rem]">
                <thead><tr className="text-left text-ink-500 border-b border-border"><th className="py-2">Product</th><th className="py-2 text-right">Qty</th><th className="py-2 text-right">Cost</th><th className="py-2 text-right">Total</th></tr></thead>
                <tbody>
                  {detail.items.map((it, i) => (
                    <tr key={i} className="border-b border-border last:border-0">
                      <td className="py-2">{it.product_name}</td>
                      <td className="py-2 text-right">{Number(it.quantity).toLocaleString()}</td>
                      <td className="py-2 text-right">{formatKES(it.cost_price)}</td>
                      <td className="py-2 text-right">{formatKES(it.line_total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-right font-bold">Total: {formatKES(detail.purchase.total_amount)}</p>
            {detail.reversals.length > 0 && (
              <div className="border-t border-border pt-3">
                <p className="font-semibold mb-2">Stock reversal history</p>
                {detail.reversals.map((movement) => (
                  <p key={movement.id} className="text-xs text-ink-500">
                    Reversal of movement {movement.reversal_of_movement_id}: product {movement.product_id}, quantity {Number(movement.quantity).toLocaleString()} — {movement.notes}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!confirmCancel} onClose={() => {
        if (cancelling) return
        setConfirmCancel(null)
        setCancelReason('')
      }} title="Cancel purchase?">
        <div className="space-y-4">
          <p className="text-sm text-ink-700">
            Cancel <strong>{confirmCancel?.purchase_reference}</strong>? This preserves the purchase and adds linked reversal movements. Cancellation is blocked if stock is no longer available or the purchase is marked paid or partially paid.
          </p>
          <Field label="Cancellation reason">
            <Input maxLength={500} required value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button disabled={cancelling} variant="secondary" onClick={() => {
              setConfirmCancel(null)
              setCancelReason('')
            }}>Keep purchase</Button>
            <Button disabled={cancelling || !cancelReason.trim()} variant="danger" onClick={cancelPurchase}>
              {cancelling ? 'Cancelling…' : 'Cancel and reverse stock'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
