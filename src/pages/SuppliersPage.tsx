import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Plus, Pencil, Trash2 } from 'lucide-react'
import { Card, PageHeader, Button, Input, Field, Modal, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import type { Supplier } from '@/lib/types'

export function SuppliersPage() {
  const toast = useToast()
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Supplier | null>(null)
  const [form, setForm] = useState({ business_name: '', contact_person: '', phone: '', email: '', location: '', payment_terms: '', notes: '' })
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<Supplier | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setSuppliers(await api.get<Supplier[]>('/suppliers'))
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  function openCreate() { setEditing(null); setForm({ business_name: '', contact_person: '', phone: '', email: '', location: '', payment_terms: '', notes: '' }); setOpen(true) }
  function openEdit(s: Supplier) {
    setEditing(s)
    setForm({ business_name: s.business_name, contact_person: s.contact_person ?? '', phone: s.phone ?? '', email: s.email ?? '', location: s.location ?? '', payment_terms: s.payment_terms ?? '', notes: s.notes ?? '' })
    setOpen(true)
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      if (editing) {
        await api.put(`/suppliers/${editing.id}`, form)
        toast('success', 'Supplier updated.')
      } else {
        await api.post('/suppliers', form)
        toast('success', 'Supplier added.')
      }
      setOpen(false); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save supplier.') }
    finally { setSaving(false) }
  }

  return (
    <div>
      <PageHeader title="Suppliers" subtitle="Manage the businesses you buy stock from." action={<Button onClick={openCreate}><Plus size={16} /> Add supplier</Button>} />

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : suppliers.length === 0 ? (
        <Card><EmptyState title="No suppliers yet" message="Add suppliers to link them to products and purchases." action={<Button onClick={openCreate}><Plus size={16} /> Add supplier</Button>} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Business</th>
                  <th className="px-5 py-3 font-medium">Contact person</th>
                  <th className="px-5 py-3 font-medium">Phone</th>
                  <th className="px-5 py-3 font-medium">Email</th>
                  <th className="px-5 py-3 font-medium">Location</th>
                  <th className="px-5 py-3 font-medium">Payment terms</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 font-medium text-ink-900">{s.business_name}</td>
                    <td className="px-5 py-3 text-ink-500">{s.contact_person ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500">{s.phone ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500">{s.email ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500">{s.location ?? '—'}</td>
                    <td className="px-5 py-3 text-ink-500">{s.payment_terms ?? '—'}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <button onClick={() => openEdit(s)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="Edit"><Pencil size={16} /></button>
                        <button onClick={() => setConfirmDelete(s)} className="p-1.5 rounded hover:bg-surface text-red-600" title="Delete"><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit supplier' : 'Add supplier'}>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Business name"><Input required value={form.business_name} onChange={(e) => setForm({ ...form, business_name: e.target.value })} /></Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Contact person"><Input value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} /></Field>
            <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          </div>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Location"><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
          <Field label="Payment terms"><Input value={form.payment_terms} onChange={(e) => setForm({ ...form, payment_terms: e.target.value })} placeholder="e.g. Net 14 days" /></Field>
          <Field label="Notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete supplier?">
        <p className="text-sm text-ink-700">This will remove <strong>{confirmDelete?.business_name}</strong>. Products linked to this supplier will become unlinked.</p>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" onClick={async () => {
            if (confirmDelete) {
              try { await api.del(`/suppliers/${confirmDelete.id}`); toast('success', 'Supplier deleted.'); setConfirmDelete(null); refresh() }
              catch (err) { toast('error', err instanceof Error ? err.message : 'Could not delete.') }
            }
          }}>Delete</Button>
        </div>
      </Modal>
    </div>
  )
}
