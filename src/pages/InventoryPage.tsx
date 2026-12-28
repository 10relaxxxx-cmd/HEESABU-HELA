import { useMemo, useState } from 'react'
import { AlertTriangle, Boxes, Download } from 'lucide-react'
import { Card, CardHeader, PageHeader, Badge, EmptyState, Skeleton, Input } from '@/components/ui'
import { useProducts } from '@/hooks/useProducts'
import { useInventoryMovements, useLowStock } from '@/hooks/useInventory'
import { useAppStore } from '@/store/appStore'
import { formatKES, formatDateTime, toCSV, downloadFile } from '@/lib/format'

export function InventoryPage() {
  const branches = useAppStore(s => s.branches)
  const [selectedBranch, setSelectedBranch] = useState('')
  const { products, error: stockError, loading: stockLoading } = useProducts(selectedBranch || null)
  const { movements, loading: movLoading } = useInventoryMovements()
  const lowStock = useLowStock()
  const [search, setSearch] = useState('')

  const inventoryValue = useMemo(
    () => products.filter((p) => p.is_active).reduce((s, p) => s + Number(p.stock_quantity) * Number(p.cost_price), 0),
    [products]
  )

  const filteredMovements = useMemo(() => {
    if (!search.trim()) return movements
    const q = search.toLowerCase()
    return movements.filter((m) => {
      const p = products.find((x) => x.id === m.product_id)
      return (p?.name ?? '').toLowerCase().includes(q) || m.movement_type.includes(q)
    })
  }, [movements, search, products])

  function exportLedger() {
    downloadFile('inventory-ledger.csv', toCSV(filteredMovements.map((m) => ({
      Date: m.created_at,
      Product: products.find((p) => p.id === m.product_id)?.name ?? m.product_id,
      Type: m.movement_type,
      Quantity: m.quantity,
      Previous: m.previous_quantity,
      'New Balance': m.new_quantity,
      Reference: m.reference_type ?? '',
      Notes: m.notes ?? '',
    }))))
  }

  return (
    <div>
      <PageHeader
        title="Inventory"
        subtitle="Stock balances and the complete movement ledger. The ledger is the source of truth for all stock history."
        action={<button onClick={exportLedger} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-white border border-border hover:bg-surface"><Download size={16} /> Export ledger</button>}
      />

      <Card className="mb-4 p-4">
        <label className="flex flex-wrap items-center gap-3 text-sm font-medium">Stock scope
          <select value={selectedBranch} onChange={e=>setSelectedBranch(e.target.value)} className="border border-border rounded-lg p-2" aria-label="Inventory stock scope">
            <option value="">All branches / company stock</option>
            {branches.map(branch=><option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
        {selectedBranch && <p className="mt-2 text-xs text-ink-500">Selected branch quantities are shown below. The movement ledger and low-stock alerts remain company-wide.</p>}
        {stockError && <p role="alert" className="mt-2 text-sm text-red-600">{stockError}</p>}
        {!stockLoading && !stockError && selectedBranch && <div className="mt-3 overflow-x-auto"><table className="w-full text-sm"><thead><tr><th className="text-left">Product</th><th className="text-right">Branch stock</th></tr></thead><tbody>{products.map(p=><tr key={p.id} className="border-t border-border"><td className="py-2">{p.name}</td><td className="text-right">{Number(p.stock_quantity)} {p.unit}</td></tr>)}</tbody></table></div>}
      </Card>
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <Card className="p-5">
          <p className="text-sm text-ink-500">{selectedBranch ? 'Branch inventory value (at cost)' : 'Total inventory value (at cost)'}</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stockLoading || stockError ? '—' : formatKES(inventoryValue)}</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-ink-500">Products tracked</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{stockLoading || stockError ? '—' : products.filter((p) => p.is_active).length}</p>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-ink-500 flex items-center gap-1"><AlertTriangle size={14} className="text-red-600" /> Low-stock alerts</p>
          <p className="text-2xl font-bold text-red-600 mt-1">{lowStock.length}</p>
        </Card>
      </div>

      {lowStock.length > 0 && (
        <Card className="mb-6 border-red-200">
          <CardHeader title="Low stock — needs restocking" />
          <div className="p-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {lowStock.map((p) => (
              <div key={p.id} className="flex items-center gap-3 border border-border rounded-lg p-3">
                <Boxes size={18} className="text-red-600 shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink-900 truncate">{p.name}</p>
                  <p className="text-xs text-ink-500">{Number(p.stock_quantity)} {p.unit} on hand · min {Number(p.min_stock_level)}</p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Stock movement ledger" action={<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter by product or type…" className="w-56" />} />
        {movLoading ? (
          <div className="p-5 space-y-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : filteredMovements.length === 0 ? (
          <EmptyState title="No stock movements yet" message="Stock received, sold, damaged or adjusted will be recorded here with a full audit trail." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium">Product</th>
                  <th className="px-5 py-3 font-medium">Type</th>
                  <th className="px-5 py-3 font-medium text-right">Qty</th>
                  <th className="px-5 py-3 font-medium text-right">Previous</th>
                  <th className="px-5 py-3 font-medium text-right">New balance</th>
                  <th className="px-5 py-3 font-medium">Reference</th>
                </tr>
              </thead>
              <tbody>
                {filteredMovements.map((m) => (
                  <tr key={m.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 text-ink-500 whitespace-nowrap">{formatDateTime(m.created_at)}</td>
                    <td className="px-5 py-3 font-medium text-ink-900">{products.find((p) => p.id === m.product_id)?.name ?? '—'}</td>
                    <td className="px-5 py-3"><Badge value={m.movement_type} /></td>
                    <td className="px-5 py-3 text-right">{Number(m.quantity).toLocaleString()}</td>
                    <td className="px-5 py-3 text-right text-ink-500">{Number(m.previous_quantity).toLocaleString()}</td>
                    <td className="px-5 py-3 text-right font-medium">{Number(m.new_quantity).toLocaleString()}</td>
                    <td className="px-5 py-3 text-ink-500">{m.reference_type ?? '—'}{m.notes ? ` · ${m.notes}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  )
}
