import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Plus, Pencil, Building2 } from 'lucide-react'
import { Card, PageHeader, Button, Input, Field, Modal, Badge, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import type { Branch } from '@/lib/types'
import { useAppStore } from '@/store/appStore'

export function BranchesPage() {
  const toast = useToast()
  const [branches, setBranches] = useState<Branch[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Branch | null>(null)
  const [form, setForm] = useState({ name: '', location: '', phone: '' })
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    const list = await api.get<Branch[]>('/branches')
    setBranches(list)
    useAppStore.getState().setBranches(list) // keep global branch selectors in sync
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  function openCreate() { setEditing(null); setForm({ name: '', location: '', phone: '' }); setOpen(true) }
  function openEdit(b: Branch) { setEditing(b); setForm({ name: b.name, location: b.location ?? '', phone: b.phone ?? '' }); setOpen(true) }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      if (editing) {
        await api.put(`/branches/${editing.id}`, form)
        toast('success', 'Branch updated.')
      } else {
        await api.post('/branches', form)
        toast('success', 'Branch created.')
      }
      setOpen(false); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not save branch.') }
    finally { setSaving(false) }
  }

  async function toggleActive(b: Branch) {
    try {
      await api.post(`/branches/${b.id}/toggle`)
      toast('success', b.is_active ? 'Branch deactivated.' : 'Branch activated.'); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not change branch status.') }
  }

  return (
    <div>
      <PageHeader title="Branches" subtitle="Run multiple locations with branch-level stock, sales and staff." action={<Button onClick={openCreate}><Plus size={16} /> Add branch</Button>} />

      {loading ? (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-36" />)}</div>
      ) : branches.length === 0 ? (
        <Card><EmptyState title="No branches" message="Add branches to operate in multiple locations." /></Card>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {branches.map((b) => (
            <Card key={b.id} className="p-5">
              <div className="flex items-start justify-between">
                <div className="w-10 h-10 rounded-lg bg-brand-50 text-brand-600 flex items-center justify-center"><Building2 size={20} /></div>
                <div className="flex gap-1">
                  {b.is_default && <Badge value="active" />}
                  <Badge value={b.is_active ? 'active' : 'cancelled'} />
                </div>
              </div>
              <h3 className="font-semibold text-ink-900 mt-3">{b.name}</h3>
              <p className="text-sm text-ink-500 mt-1">{b.location ?? 'No location set'}</p>
              <p className="text-sm text-ink-500">{b.phone ?? 'No phone set'}</p>
              <div className="flex gap-2 mt-4">
                <Button variant="secondary" size="sm" onClick={() => openEdit(b)}><Pencil size={14} /> Edit</Button>
                {!b.is_default && <Button variant="secondary" size="sm" onClick={() => toggleActive(b)}>{b.is_active ? 'Deactivate' : 'Activate'}</Button>}
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit branch' : 'Add branch'}>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Branch name"><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. CBD Branch" /></Field>
          <Field label="Location"><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="e.g. Kenyatta Avenue" /></Field>
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
