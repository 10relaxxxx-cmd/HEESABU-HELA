import { useState, type FormEvent } from 'react'
import { Plus, Pencil, Trash2 } from 'lucide-react'
import { Card, PageHeader, Button, Input, Field, Modal, EmptyState, Skeleton } from '@/components/ui'
import { useProducts, createCategory, updateCategory, deleteCategory } from '@/hooks/useProducts'
import { useToast } from '@/components/Toast'
import type { ProductCategory } from '@/lib/types'

export function CategoriesPage() {
  const toast = useToast()
  const { categories, loading, refresh } = useProducts()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<ProductCategory | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState<ProductCategory | null>(null)

  function openCreate() { setEditing(null); setName(''); setDescription(''); setOpen(true) }
  function openEdit(c: ProductCategory) { setEditing(c); setName(c.name); setDescription(c.description ?? ''); setOpen(true) }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      if (editing) {
        await updateCategory(editing.id, name, description || null)
        toast('success', 'Category updated.')
      } else {
        await createCategory(name)
        toast('success', 'Category created.')
      }
      setOpen(false); refresh()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not save category.')
    } finally { setSaving(false) }
  }

  return (
    <div>
      <PageHeader title="Categories" subtitle="Organise products into categories for faster browsing and reporting." action={<Button onClick={openCreate}><Plus size={16} /> Add category</Button>} />

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : categories.length === 0 ? (
        <Card><EmptyState title="No categories yet" message="Create categories like 'Groceries', 'Electronics' or 'Clothing' to organise your catalogue." action={<Button onClick={openCreate}><Plus size={16} /> Add category</Button>} /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Name</th>
                  <th className="px-5 py-3 font-medium">Description</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 font-medium text-ink-900">{c.name}</td>
                    <td className="px-5 py-3 text-ink-500">{c.description ?? '—'}</td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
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

      <Modal open={open} onClose={() => setOpen(false)} title={editing ? 'Edit category' : 'Add category'}>
        <form onSubmit={submit} className="space-y-4">
          <Field label="Category name"><Input required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Groceries" /></Field>
          <Field label="Description (optional)"><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!confirmDelete} onClose={() => setConfirmDelete(null)} title="Delete category?">
        <p className="text-sm text-ink-700">Products in <strong>{confirmDelete?.name}</strong> will become uncategorised. This cannot be undone.</p>
        <div className="flex justify-end gap-2 mt-6">
          <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
          <Button variant="danger" onClick={async () => {
            if (confirmDelete) {
              try { await deleteCategory(confirmDelete.id); toast('success', 'Category deleted.'); setConfirmDelete(null); refresh() }
              catch (err) { toast('error', err instanceof Error ? err.message : 'Could not delete.') }
            }
          }}>Delete</Button>
        </div>
      </Modal>
    </div>
  )
}
