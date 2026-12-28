import { useMemo, useRef, useState, type FormEvent } from 'react'
import { Plus, Search, Pencil, Trash2, Download, HandCoins, History } from 'lucide-react'
import { Card, PageHeader, Button, Input, Field, Modal, EmptyState, Skeleton } from '@/components/ui'
import { useCustomers, createCustomer, updateCustomer, deleteCustomer, recordRepayment } from '@/hooks/useCustomers'
import { useToast } from '@/components/Toast'
import { formatKES, formatDate, toCSV, downloadFile } from '@/lib/format'
import { api } from '@/lib/api'
import type { Customer, Sale } from '@/lib/types'

export function CustomersPage() {
  const toast = useToast()
  const { customers, loading, refresh } = useCustomers()
  const [history, setHistory] = useState<{customer: Customer; sales: Sale[]; error?: string} | null>(null)
  async function viewHistory(customer: Customer) {
    try { setHistory({customer,sales:await api.get<Sale[]>(`/sales?customerId=${customer.id}`)}) }
    catch { setHistory({customer,sales:[],error:'Could not retrieve customer history.'}) }
  }
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Customer | null>(null)
  const [form, setForm] = useState({ name: '', phone: '', email: '', location: '', notes: '', credit_limit: 0 })
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<Customer | null>(null)
  const [repayFor, setRepayFor] = useState<Customer | null>(null)
  const [repayAmount, setRepayAmount] = useState('')
  const [repayMethod, setRepayMethod] = useState('cash')
  const [repaying, setRepaying] = useState(false)
  const repaymentRequest = useRef<{ fingerprint: string; key: string } | null>(null)

  const filtered = useMemo(() => {
    if (!search.trim()) return customers
    const q = search.toLowerCase()
    return customers.filter((c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(q) || (c.email ?? '').toLowerCase().includes(q))
  }, [customers, search])

  function openCreate() { setEditing(null); setForm({ name: '', phone: '', email: '', location: '', notes: '', credit_limit: 0 }); setOpen(true) }
  function openEdit(c: Customer) {
    setEditing(c)
    setForm({ name: c.name, phone: c.phone ?? '', email: c.email ?? '', location: c.location ?? '', notes: c.notes ?? '', credit_limit: Number(c.credit_limit) })
    setOpen(true)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      const payload = { ...form, phone: form.phone || null, email: form.email || null, location: form.location || null, notes: form.notes || null }
      if (editing) { await updateCustomer(editing.id, payload); toast('success', 'Customer updated.') }
      else { await createCustomer(payload); toast('success', 'Customer added.') }
      setOpen(false); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save customer.') }
    finally { setSaving(false) }
  }

  async function submitRepayment() {
    if (!repayFor || repaying) return
    const amt = Number(repayAmount)
    if (!Number.isFinite(amt) || amt <= 0) { toast('error', 'Enter a valid amount.'); return }
    const fingerprint = JSON.stringify([repayFor.id, amt, repayMethod])
    if (repaymentRequest.current?.fingerprint !== fingerprint) {
      repaymentRequest.current = { fingerprint, key: crypto.randomUUID() }
    }
    setRepaying(true)
    try {
      await recordRepayment(repayFor.id, amt, repaymentRequest.current.key, repayMethod)
      toast('success', 'Repayment recorded.')
      repaymentRequest.current = null
      setRepayFor(null); setRepayAmount(''); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not record repayment.') }
    finally { setRepaying(false) }
  }

  function exportCSV() {
    downloadFile('customers.csv', toCSV(filtered.map((c) => ({
      Name: c.name, Phone: c.phone ?? '', Email: c.email ?? '', Location: c.location ?? '',
      'Credit Limit': c.credit_limit, 'Outstanding Balance': c.outstanding_balance, 'Total Purchases': c.total_purchases,
    }))))
  }

  return (
    <div>
      <PageHeader
        title="Customers"
        subtitle="Manage customer records, credit limits and purchase history."
        action={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={exportCSV}><Download size={16} /> Export</Button>
            <Button onClick={openCreate}><Plus size={16} /> Add customer</Button>
          </div>
        }
      />

      <Card className="mb-4 p-4">
        <div className="relative max-w-md">
          <Search size={16} className="absolute left-3 top-2.5 text-ink-500" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, phone or email…" className="pl-9" />
        </div>
      </Card>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : filtered.length === 0 ? (
        <Card><EmptyState title="No customers yet" message="Add customers to track purchases and offer credit." action={<Button onClick={openCreate}><Plus size={16} /> Add customer</Button>} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Customer</th>
                  <th className="px-5 py-3 font-medium">Contact</th>
                  <th className="px-5 py-3 font-medium text-right">Total purchases</th>
                  <th className="px-5 py-3 font-medium text-right">Credit limit</th>
                  <th className="px-5 py-3 font-medium text-right">Outstanding</th>
                  <th className="px-5 py-3 font-medium">Last purchase</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3">
                      <p className="font-medium text-ink-900">{c.name}</p>
                      <p className="text-xs text-ink-500">{c.location ?? ''}</p>
                    </td>
                    <td className="px-5 py-3 text-ink-500">{c.phone ?? '—'}<br />{c.email ?? ''}</td>
                    <td className="px-5 py-3 text-right">{formatKES(c.total_purchases)}</td>
                    <td className="px-5 py-3 text-right">{formatKES(c.credit_limit)}</td>
                    <td className="px-5 py-3 text-right">
                      <span className={Number(c.outstanding_balance) > 0 ? 'text-red-600 font-semibold' : ''}>{formatKES(c.outstanding_balance)}</span>
                    </td>
                    <td className="px-5 py-3 text-ink-500">{formatDate(c.last_purchase_at)}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        {Number(c.outstanding_balance) > 0 && (
                          <button onClick={() => setRepayFor(c)} className="p-1.5 rounded hover:bg-surface text-brand-600" title="Record repayment"><HandCoins size={16} /></button>
                        )}
                        <button aria-label={`Purchase history for ${c.name}`} title="Purchase history" onClick={() => viewHistory(c)} className="p-1.5 rounded hover:bg-surface text-ink-700"><History size={16} /></button>
                        <button onClick={() => openEdit(c)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="Edit"><Pencil size={16} /></button>
                        <button onClick={() => setConfirmDelete(c)} className="p-1.5 rounded hover:bg-surface text-red-600" title="Delete"><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={!!history} onClose={()=>setHistory(null)} title={`Purchase history — ${history?.customer.name ?? ''}`}>
        {history && <div className="space-y-2">
          {history.error ? <p role="alert" className="text-red-700">{history.error}</p> : history.sales.length === 0 ? <p>No recorded sales for this customer.</p> : <>
            <p className="text-xs text-ink-500">Latest 200 recorded sales</p>
            <div className="max-h-80 overflow-auto">{history.sales.map(s=><div key={s.id} className="flex justify-between gap-3 border-b border-border py-2 text-sm"><div><p className="font-semibold">{s.receipt_number}</p><p className="text-xs text-ink-500">{formatDate(s.sale_date)} · {s.payment_status}</p></div><span>{formatKES(s.total)}</span></div>)}</div>
          </>}
        </div>}
      </Modal>
      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit customer' : 'Add customer'}>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Full name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="07XX XXX XXX" /></Field>
            <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          </div>
          <Field label="Location"><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Credit limit (KES)"><Input type="number" min="0" step="0.01" value={form.credit_limit} onChange={(e) => setForm({ ...form, credit_limit: Number(e.target.value) })} /></Field>
          <Field label="Notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!repayFor} onClose={() => {
        if (repaying) return
        repaymentRequest.current = null
        setRepayFor(null)
      }} title={`Repayment — ${repayFor?.name ?? ''}`}>
        <div className="space-y-4">
          <p className="text-sm text-ink-700">Outstanding balance: <strong>{formatKES(repayFor?.outstanding_balance ?? 0)}</strong></p>
          <Field label="Amount (KES)"><Input disabled={repaying} type="number" min="0.01" step="0.01" value={repayAmount} onChange={(e) => setRepayAmount(e.target.value)} /></Field>
          <Field label="Method">
            <select disabled={repaying} value={repayMethod} onChange={(e) => setRepayMethod(e.target.value)} className="w-full px-3 py-2 border border-border rounded-lg text-sm">
              <option value="cash">Cash</option>
              <option value="mpesa">M-Pesa</option>
              <option value="bank">Bank transfer</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button disabled={repaying} variant="secondary" onClick={() => {
              repaymentRequest.current = null
              setRepayFor(null)
            }}>Cancel</Button>
            <Button disabled={repaying} onClick={submitRepayment}>{repaying ? 'Recording…' : 'Record repayment'}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete customer?">
        <p className="text-sm text-ink-700">Customers with outstanding balances or financial history cannot be deleted. This protects their sales and repayment records.</p>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" onClick={async () => {
            if (confirmDelete) {
              try { await deleteCustomer(confirmDelete.id); toast('success', 'Customer deleted.'); setConfirmDelete(null); refresh() }
              catch (err) { toast('error', err instanceof Error ? err.message : 'Could not delete.') }
            }
          }}>Delete</Button>
        </div>
      </Modal>
    </div>
  )
}
