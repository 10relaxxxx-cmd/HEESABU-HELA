import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Plus, Search, Pencil, Archive, RotateCcw, Download, Upload, Barcode, Trash2 } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Field, Modal, Badge, EmptyState, Skeleton } from '@/components/ui'
import { useProducts, createProduct, updateProduct, archiveProduct, restoreProduct, generateSKU, type ProductInput } from '@/hooks/useProducts'
import { useToast } from '@/components/Toast'
import { formatKES, profitMargin, toCSV, downloadFile } from '@/lib/format'
import { api } from '@/lib/api'
import type { Product, Supplier } from '@/lib/types'

const emptyForm: ProductInput = {
  name: '', sku: '', barcode: null, description: null, category_id: null, supplier_id: null,
  cost_price: 0, selling_price: 0, min_stock_level: 5, unit: 'pcs', tax_rate: 0, image_url: null, is_active: true,
}

export function ProductsPage() {
  const toast = useToast()
  const [params] = useSearchParams()
  const { products, categories, loading, refresh } = useProducts()

  const query = params.get('q') ?? ''
  const [search, setSearch] = useState(query)
  useEffect(() => setSearch(query), [query])
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [stockFilter, setStockFilter] = useState('all')
  const [sort, setSort] = useState('newest')
  const [showArchived, setShowArchived] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [form, setForm] = useState<ProductInput>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [confirmArchive, setConfirmArchive] = useState<Product | null>(null)

  useEffect(() => {
    api.get<Supplier[]>('/suppliers').then(setSuppliers).catch(() => {})
  }, [])

  useEffect(() => {
    window.addEventListener('hh-assistant-catalog-change', refresh)
    return () => window.removeEventListener('hh-assistant-catalog-change', refresh)
  }, [refresh])

  const filtered = useMemo(() => {
    let list = products.filter((p) => showArchived ? true : p.is_active)
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').includes(q))
    }
    if (categoryFilter !== 'all') list = list.filter((p) => p.category_id === Number(categoryFilter))
    if (stockFilter === 'low') list = list.filter((p) => Number(p.stock_quantity) <= Number(p.min_stock_level))
    if (stockFilter === 'out') list = list.filter((p) => Number(p.stock_quantity) <= 0)
    if (stockFilter === 'in') list = list.filter((p) => Number(p.stock_quantity) > Number(p.min_stock_level))
    switch (sort) {
      case 'name': list = [...list].sort((a, b) => a.name.localeCompare(b.name)); break
      case 'price_high': list = [...list].sort((a, b) => Number(b.selling_price) - Number(a.selling_price)); break
      case 'price_low': list = [...list].sort((a, b) => Number(a.selling_price) - Number(b.selling_price)); break
      case 'stock_low': list = [...list].sort((a, b) => Number(a.stock_quantity) - Number(b.stock_quantity)); break
      default: break
    }
    return list
  }, [products, search, categoryFilter, stockFilter, sort, showArchived])

  function openCreate() {
    setEditing(null)
    setForm({ ...emptyForm })
    setModalOpen(true)
    generateSKU().then((sku) => setForm((f) => ({ ...f, sku }))).catch(() => {})
  }

  function openEdit(p: Product) {
    setEditing(p)
    setForm({
      name: p.name, sku: p.sku, barcode: p.barcode, description: p.description,
      category_id: p.category_id, supplier_id: p.supplier_id,
      cost_price: Number(p.cost_price), selling_price: Number(p.selling_price),
      min_stock_level: Number(p.min_stock_level), unit: p.unit, tax_rate: Number(p.tax_rate),
      image_url: p.image_url, is_active: p.is_active,
    })
    setModalOpen(true)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (Number(form.selling_price) < 0 || Number(form.cost_price) < 0) { toast('error', 'Prices cannot be negative.'); return }
    setSaving(true)
    try {
      if (editing) {
        await updateProduct(editing.id, form)
        toast('success', 'Product updated.')
      } else {
        await createProduct(form)
        toast('success', 'Product created. Add opening stock from Stock Adjustments.')
      }
      setModalOpen(false)
      refresh()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save product.')
    } finally { setSaving(false) }
  }

  function exportCSV() {
    downloadFile('products.csv', toCSV(filtered.map((p) => ({
      Name: p.name, SKU: p.sku, Barcode: p.barcode ?? '', Category: categories.find((c) => c.id === p.category_id)?.name ?? '',
      'Cost Price': p.cost_price, 'Selling Price': p.selling_price, Stock: p.stock_quantity,
      'Min Stock': p.min_stock_level, Unit: p.unit, 'Tax %': p.tax_rate, Active: p.is_active,
    }))))
  }

  async function importCSV(file: File) {
    const text = await file.text()
    const lines = text.trim().split('\n')
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase())
    const idx = (name: string) => headers.indexOf(name)
    let created = 0, skipped = 0
    for (const line of lines.slice(1)) {
      const cols = line.split(',').map((c) => c.trim())
      const name = cols[idx('name')] ?? cols[0]
      if (!name) { skipped++; continue }
      try {
        await createProduct({
          ...emptyForm,
          name,
          sku: cols[idx('sku')] || (await generateSKU()),
          barcode: cols[idx('barcode')] || null,
          cost_price: Number(cols[idx('cost price')] ?? cols[idx('cost_price')] ?? 0) || 0,
          selling_price: Number(cols[idx('selling price')] ?? cols[idx('selling_price')] ?? 0) || 0,
          min_stock_level: Number(cols[idx('min stock')] ?? 5) || 5,
          unit: cols[idx('unit')] || 'pcs',
        })
        created++
      } catch { skipped++ }
    }
    toast('success', `Imported ${created} products${skipped ? `, skipped ${skipped}` : ''}.`)
    refresh()
  }

  const margin = profitMargin(Number(form.cost_price), Number(form.selling_price))

  return (
    <div>
      <PageHeader
        title="Products"
        subtitle="Register and manage your product catalogue."
        action={
          <div className="flex gap-2 flex-wrap">
            <Button variant="secondary" onClick={exportCSV}><Download size={16} /> Export</Button>
            <label className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-white border border-border hover:bg-surface cursor-pointer">
              <Upload size={16} /> Import CSV
              <input type="file" accept=".csv" className="hidden" onChange={(e) => e.target.files?.[0] && importCSV(e.target.files[0])} />
            </label>
            <Button onClick={openCreate}><Plus size={16} /> Add product</Button>
          </div>
        }
      />

      <Card className="mb-4 p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-3">
          <div className="relative sm:col-span-2">
            <Search size={16} className="absolute left-3 top-2.5 text-ink-500" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, SKU or barcode…" className="pl-9" />
          </div>
          <Select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="all">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select value={stockFilter} onChange={(e) => setStockFilter(e.target.value)}>
            <option value="all">All stock levels</option>
            <option value="in">In stock</option>
            <option value="low">Low stock</option>
            <option value="out">Out of stock</option>
          </Select>
          <Select value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="newest">Newest first</option>
            <option value="name">Name A–Z</option>
            <option value="price_high">Price: high to low</option>
            <option value="price_low">Price: low to high</option>
            <option value="stock_low">Stock: lowest first</option>
          </Select>
        </div>
        <label className="flex items-center gap-2 mt-3 text-sm text-ink-700">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="rounded" />
          Show archived products
        </label>
      </Card>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
      ) : filtered.length === 0 ? (
        <Card><EmptyState title="No products found" message={products.length === 0 ? 'Add your first product to start selling. You can also import a CSV catalogue.' : 'Try adjusting your search or filters.'} action={products.length === 0 ? <Button onClick={openCreate}><Plus size={16} /> Add product</Button> : undefined} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Product</th>
                  <th className="px-5 py-3 font-medium">SKU / Barcode</th>
                  <th className="px-5 py-3 font-medium">Category</th>
                  <th className="px-5 py-3 font-medium text-right">Cost</th>
                  <th className="px-5 py-3 font-medium text-right">Price</th>
                  <th className="px-5 py-3 font-medium text-right">Margin</th>
                  <th className="px-5 py-3 font-medium text-right">Stock</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const low = Number(p.stock_quantity) <= Number(p.min_stock_level)
                  return (
                    <tr key={p.id} className="border-b border-border last:border-0 hover:bg-surface">
                      <td className="px-5 py-3">
                        <p className="font-medium text-ink-900">{p.name}</p>
                        <p className="text-xs text-ink-500">{p.unit}</p>
                      </td>
                      <td className="px-5 py-3 text-ink-500">
                        {p.sku}
                        {p.barcode && <span className="flex items-center gap-1 text-xs mt-0.5"><Barcode size={12} /> {p.barcode}</span>}
                      </td>
                      <td className="px-5 py-3 text-ink-500">{categories.find((c) => c.id === p.category_id)?.name ?? '—'}</td>
                      <td className="px-5 py-3 text-right">{formatKES(p.cost_price)}</td>
                      <td className="px-5 py-3 text-right font-medium">{formatKES(p.selling_price)}</td>
                      <td className="px-5 py-3 text-right">{profitMargin(Number(p.cost_price), Number(p.selling_price)).toFixed(1)}%</td>
                      <td className="px-5 py-3 text-right">
                        <span className={low ? 'text-red-600 font-semibold' : ''}>{Number(p.stock_quantity).toLocaleString()}</span>
                        {low && <Badge value="low" />}
                      </td>
                      <td className="px-5 py-3"><Badge value={p.is_active ? 'active' : 'cancelled'} /></td>
                      <td className="px-5 py-3">
                        <div className="flex justify-end gap-1">
                          <button onClick={() => openEdit(p)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="Edit"><Pencil size={16} /></button>
                          {p.is_active ? (
                            <button onClick={() => setConfirmArchive(p)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="Archive"><Archive size={16} /></button>
                          ) : (
                            <button onClick={async () => { await restoreProduct(p.id); refresh() }} className="p-1.5 rounded hover:bg-surface text-brand-600" title="Restore"><RotateCcw size={16} /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'Edit product' : 'Add product'} wide>
        <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2"><Field label="Product name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Unga ya Ugali 2kg" /></Field></div>
          <Field label="SKU"><Input required value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} /></Field>
          <Field label="Barcode (optional)"><Input value={form.barcode ?? ''} onChange={(e) => setForm({ ...form, barcode: e.target.value || null })} placeholder="Scan or type barcode" /></Field>
          <Field label="Category">
            <Select value={form.category_id ?? ''} onChange={(e) => setForm({ ...form, category_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">No category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Supplier">
            <Select value={form.supplier_id ?? ''} onChange={(e) => setForm({ ...form, supplier_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">No supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.business_name}</option>)}
            </Select>
          </Field>
          <Field label="Cost price (KES)"><Input type="number" min="0" step="0.01" required value={form.cost_price} onChange={(e) => setForm({ ...form, cost_price: Number(e.target.value) })} /></Field>
          <Field label="Selling price (KES)"><Input type="number" min="0" step="0.01" required value={form.selling_price} onChange={(e) => setForm({ ...form, selling_price: Number(e.target.value) })} /></Field>
          <Field label="Minimum stock level"><Input type="number" min="0" step="0.001" value={form.min_stock_level} onChange={(e) => setForm({ ...form, min_stock_level: Number(e.target.value) })} /></Field>
          <Field label="Unit of measurement">
            <Select value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })}>
              {['pcs', 'kg', 'g', 'litre', 'ml', 'box', 'pack', 'dozen', 'metre', 'bag'].map((u) => <option key={u} value={u}>{u}</option>)}
            </Select>
          </Field>
          <Field label="Tax rate (%)"><Input type="number" min="0" max="100" step="0.01" value={form.tax_rate} onChange={(e) => setForm({ ...form, tax_rate: Number(e.target.value) })} /></Field>
          <Field label="Profit margin"><Input value={`${margin.toFixed(1)}%`} disabled /></Field>
          <div className="sm:col-span-2"><Field label="Description"><Input value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value || null })} /></Field></div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" checked={form.is_active} onChange={(e) => setForm({ ...form, is_active: e.target.checked })} className="rounded" />
            Active (available for sale)
          </label>
          <div className="sm:col-span-2 flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Create product'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!confirmArchive} onClose={() => setConfirmArchive(null)} title="Archive product?">
        <p className="text-sm text-ink-700">
          <strong>{confirmArchive?.name}</strong> will be archived. It will no longer appear in the POS, but historical sales records are preserved.
        </p>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="secondary" onClick={() => setConfirmArchive(null)}>Cancel</Button>
          <Button variant="danger" onClick={async () => {
            if (confirmArchive) { await archiveProduct(confirmArchive.id); toast('success', 'Product archived.'); setConfirmArchive(null); refresh() }
          }}><Trash2 size={16} /> Archive</Button>
        </div>
      </Modal>
    </div>
  )
}
