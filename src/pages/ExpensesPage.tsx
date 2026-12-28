import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Plus, Pencil, Trash2, Download } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Field, Modal, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { useToast } from '@/components/Toast'
import { formatKES, formatDate, toCSV, downloadFile } from '@/lib/format'
import type { Expense } from '@/lib/types'

const DEFAULT_CATEGORIES = ['Rent', 'Electricity', 'Water', 'Transport', 'Salaries', 'Internet', 'Maintenance', 'Packaging', 'Other']

export function ExpensesPage() {
  const activeBranchId = useAppStore((s) => s.activeBranchId)
  const toast = useToast()

  const [expenses, setExpenses] = useState<Expense[]>([])
  const [categories, setCategories] = useState<{ id: number; name: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Expense | null>(null)
  const [form, setForm] = useState({ description: '', category_id: '', amount: 0, payment_method: 'cash', expense_date: new Date().toISOString().slice(0, 10) })
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<Expense | null>(null)
  const [monthFilter, setMonthFilter] = useState(new Date().toISOString().slice(0, 7))

  const refresh = useCallback(async () => {
    setLoading(true)
    const [ex, cats] = await Promise.all([
      api.get<Expense[]>('/expenses'),
      api.get<{ id: number; name: string }[]>('/expense-categories'),
    ])
    setExpenses(ex)
    setCategories(cats)
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const filtered = useMemo(() => {
    if (!monthFilter) return expenses
    return expenses.filter((e) => e.expense_date.slice(0, 7) === monthFilter)
  }, [expenses, monthFilter])

  const monthTotal = filtered.reduce((s, e) => s + Number(e.amount), 0)

  const byCategory = useMemo(() => {
    const map = new Map<string, number>()
    for (const e of filtered) {
      const name = categories.find((c) => c.id === e.category_id)?.name ?? 'Uncategorised'
      map.set(name, (map.get(name) ?? 0) + Number(e.amount))
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [filtered, categories])

  function openCreate() { setEditing(null); setForm({ description: '', category_id: '', amount: 0, payment_method: 'cash', expense_date: new Date().toISOString().slice(0, 10) }); setOpen(true) }
  function openEdit(e: Expense) {
    setEditing(e)
    setForm({ description: e.description, category_id: e.category_id ? String(e.category_id) : '', amount: Number(e.amount), payment_method: e.payment_method, expense_date: e.expense_date })
    setOpen(true)
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault()
    setSaving(true)
    try {
      const payload = {
        description: form.description,
        category_id: form.category_id ? (form.category_id.startsWith('new:') ? form.category_id : Number(form.category_id)) : null,
        amount: form.amount,
        payment_method: form.payment_method,
        expense_date: form.expense_date,
        branch_id: activeBranchId,
      }
      if (editing) {
        await api.put(`/expenses/${editing.id}`, payload)
        toast('success', 'Expense updated.')
      } else {
        await api.post('/expenses', payload)
        toast('success', 'Expense recorded.')
      }
      setOpen(false); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save expense.') }
    finally { setSaving(false) }
  }

  function exportCSV() {
    downloadFile('expenses.csv', toCSV(filtered.map((e) => ({
      Date: e.expense_date, Description: e.description,
      Category: categories.find((c) => c.id === e.category_id)?.name ?? '',
      Amount: e.amount, Method: e.payment_method,
    }))))
  }

  return (
    <div>
      <PageHeader
        title="Expenses"
        subtitle="Track rent, utilities, transport, salaries and other operating costs."
        action={
          <div className="flex gap-2 items-center flex-wrap">
            <Input type="month" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} className="w-auto" />
            <Button variant="secondary" onClick={exportCSV}><Download size={16} /> Export</Button>
            <Button onClick={openCreate}><Plus size={16} /> Add expense</Button>
          </div>
        }
      />

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card className="p-5">
          <p className="text-sm text-ink-500">Total expenses ({monthFilter || 'all time'})</p>
          <p className="text-2xl font-bold text-ink-900 mt-1">{formatKES(monthTotal)}</p>
        </Card>
        <Card className="lg:col-span-2 p-5">
          <p className="text-sm text-ink-500 mb-3">Breakdown by category</p>
          {byCategory.length === 0 ? (
            <p className="text-sm text-ink-500">No expenses in this period.</p>
          ) : (
            <div className="space-y-2">
              {byCategory.map(([name, amt]) => (
                <div key={name} className="flex items-center gap-3">
                  <span className="w-32 text-sm truncate">{name}</span>
                  <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-brand-500" style={{ width: `${monthTotal ? (amt / monthTotal) * 100 : 0}%` }} />
                  </div>
                  <span className="text-sm font-medium w-28 text-right">{formatKES(amt)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : filtered.length === 0 ? (
        <Card><EmptyState title="No expenses recorded" message="Record rent, electricity, transport and other costs to see true profit." action={<Button onClick={openCreate}><Plus size={16} /> Add expense</Button>} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium">Description</th>
                  <th className="px-5 py-3 font-medium">Category</th>
                  <th className="px-5 py-3 font-medium">Method</th>
                  <th className="px-5 py-3 font-medium text-right">Amount</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((e) => (
                  <tr key={e.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 text-ink-500">{formatDate(e.expense_date)}</td>
                    <td className="px-5 py-3 font-medium text-ink-900">{e.description}</td>
                    <td className="px-5 py-3 text-ink-500">{categories.find((c) => c.id === e.category_id)?.name ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500 capitalize">{e.payment_method}</td>
                    <td className="px-5 py-3 text-right font-medium">{formatKES(e.amount)}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <button onClick={() => openEdit(e)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="Edit"><Pencil size={16} /></button>
                        <button onClick={() => setConfirmDelete(e)} className="p-1.5 rounded hover:bg-surface text-red-600" title="Delete"><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit expense' : 'Add expense'}>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Description"><Input required value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="e.g. Monthly rent — shop premises" /></Field>
          <Field label="Category">
            <Select value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
              <option value="">Select category…</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              {DEFAULT_CATEGORIES.filter((d) => !categories.some((c) => c.name === d)).map((d) => <option key={d} value={`new:${d}`}>{d} (new)</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Amount (KES)"><Input type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })} /></Field>
            <Field label="Payment method">
              <Select value={form.payment_method} onChange={(e) => setForm({ ...form, payment_method: e.target.value })}>
                <option value="cash">Cash</option>
                <option value="mpesa">M-Pesa</option>
                <option value="bank">Bank</option>
                <option value="card">Card</option>
              </Select>
            </Field>
          </div>
          <Field label="Date"><Input type="date" required value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete expense?">
        <p className="text-sm text-ink-700">This will remove <strong>{confirmDelete?.description}</strong> ({formatKES(confirmDelete?.amount ?? 0)}).</p>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" onClick={async () => {
            if (confirmDelete) {
              try { await api.del(`/expenses/${confirmDelete.id}`); toast('success', 'Expense deleted.'); setConfirmDelete(null); refresh() }
              catch (err) { toast('error', err instanceof Error ? err.message : 'Could not delete.') }
            }
          }}>Delete</Button>
        </div>
      </Modal>
    </div>
  )
}
