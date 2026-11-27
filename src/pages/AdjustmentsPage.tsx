import { useState, type FormEvent } from 'react'
import { ArrowLeftRight, Info } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Field, EmptyState } from '@/components/ui'
import { useProducts } from '@/hooks/useProducts'
import { adjustStock } from '@/hooks/useInventory'
import { useAppStore } from '@/store/appStore'
import { useToast } from '@/components/Toast'

const TYPES = [
  { value: 'initial', label: 'Initial stock (opening balance)' },
  { value: 'received', label: 'Stock received' },
  { value: 'damaged', label: 'Damaged / expired' },
  { value: 'adjustment', label: 'Manual adjustment' },
  { value: 'correction', label: 'Correction' },
  { value: 'returned', label: 'Customer return' },
]

export function AdjustmentsPage() {
  const activeBranchId = useAppStore((s) => s.activeBranchId)
  const toast = useToast()
  const { products, refresh } = useProducts()

  const [productId, setProductId] = useState<number | ''>('')
  const [type, setType] = useState('initial')
  const [quantity, setQuantity] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)

  const selected = products.find((p) => p.id === productId)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!productId) { toast('error', 'Select a product.'); return }
    const qty = Number(quantity)
    if (!qty || qty <= 0) { toast('error', 'Enter a quantity greater than zero.'); return }
    setBusy(true)
    try {
      const newQty = await adjustStock({
        branchId: activeBranchId,
        productId: Number(productId),
        movementType: type as 'initial' | 'received' | 'damaged' | 'adjustment' | 'correction' | 'returned',
        quantity: qty,
        notes: notes || undefined,
      })
      toast('success', `Stock updated. New balance: ${newQty.toLocaleString()} ${selected?.unit ?? ''}.`)
      setQuantity(''); setNotes('')
      refresh()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not adjust stock.')
    } finally { setBusy(false) }
  }

  return (
    <div>
      <PageHeader title="Stock Adjustments" subtitle="Record opening stock, receipts, damage and corrections. Every change is written to the inventory ledger." />

      <div className="grid lg:grid-cols-2 gap-6">
        <Card className="p-6">
          <h3 className="font-semibold text-ink-900 flex items-center gap-2 mb-4"><ArrowLeftRight size={18} className="text-brand-600" /> New adjustment</h3>
          {products.filter((p) => p.is_active).length === 0 ? (
            <EmptyState title="No products yet" message="Add products first, then return here to record stock." />
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <Field label="Product">
                <Select required value={productId} onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">Select a product…</option>
                  {products.filter((p) => p.is_active).map((p) => (
                    <option key={p.id} value={p.id}>{p.name} — {Number(p.stock_quantity).toLocaleString()} {p.unit} on hand</option>
                  ))}
                </Select>
              </Field>
              <Field label="Movement type">
                <Select value={type} onChange={(e) => setType(e.target.value)}>
                  {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </Select>
              </Field>
              <Field label={`Quantity (${selected?.unit ?? 'units'})`}>
                <Input type="number" min="0.001" step="any" required value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="e.g. 50" />
              </Field>
              <Field label="Notes (optional)">
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Opening stock count, 26 Nov" />
              </Field>
              <Button className="w-full" disabled={busy}>{busy ? 'Recording…' : 'Record stock movement'}</Button>
            </form>
          )}
        </Card>

        <Card className="p-6">
          <h3 className="font-semibold text-ink-900 flex items-center gap-2 mb-4"><Info size={18} className="text-brand-600" /> How stock works</h3>
          <ul className="space-y-3 text-sm text-ink-700">
            <li><strong>Initial stock</strong> — opening balances when you start using HESABU HELA.</li>
            <li><strong>Received</strong> — stock arriving from a supplier or delivery.</li>
            <li><strong>Damaged</strong> — expired, broken or spoiled goods removed from shelves.</li>
            <li><strong>Adjustment / Correction</strong> — fix counts after a physical stocktake.</li>
            <li><strong>Returned</strong> — customer returns put back into stock.</li>
          </ul>
          <div className="mt-5 p-4 bg-surface rounded-lg text-sm text-ink-700">
            Stock changes are processed by a secure server-side function inside a database transaction. The system will refuse to take stock below zero unless your business settings explicitly allow negative stock — this protects you from inventory errors.
          </div>
        </Card>
      </div>
    </div>
  )
}
