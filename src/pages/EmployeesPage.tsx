import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { UserPlus, ShieldAlert } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Field, Modal, Badge, EmptyState, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useToast } from '@/components/Toast'
import type { BusinessMember, Role } from '@/lib/types'

const ROLES: { value: Role; label: string; desc: string }[] = [
  { value: 'owner', label: 'Owner', desc: 'Full control including subscriptions and settings.' },
  { value: 'admin', label: 'Administrator', desc: 'Manages staff, branches and business settings.' },
  { value: 'manager', label: 'Manager', desc: 'Reviews operations, sales and inventory.' },
  { value: 'cashier', label: 'Cashier', desc: 'Processes sales at the Point of Sale.' },
  { value: 'inventory_manager', label: 'Inventory Manager', desc: 'Manages products and stock movements.' },
  { value: 'accountant', label: 'Accountant', desc: 'Views financial reports, expenses and credit.' },
]

export function EmployeesPage() {
  const toast = useToast()
  const [members, setMembers] = useState<BusinessMember[]>([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ email: '', full_name: '', role: 'cashier' as Role })
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    setMembers(await api.get<BusinessMember[]>('/employees'))
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  async function invite(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    try {
      await api.post('/employees', form)
      toast('success', 'Employee added to the business.')
      setOpen(false); setForm({ email: '', full_name: '', role: 'cashier' }); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not add employee.') }
    finally { setSaving(false) }
  }

  async function changeRole(m: BusinessMember, role: Role) {
    try {
      await api.put(`/employees/${m.id}`, { role })
      toast('success', 'Role updated.'); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not update role.') }
  }

  async function toggleStatus(m: BusinessMember) {
    try {
      const { status } = await api.post<{ status: string }>(`/employees/${m.id}/toggle-status`)
      toast('success', status === 'suspended' ? 'Access revoked.' : 'Access restored.'); refresh()
    } catch (err) { toast('error', err instanceof Error ? err.message : 'Could not change status.') }
  }

  return (
    <div>
      <PageHeader title="Employees" subtitle="Add staff and assign roles. Permissions are enforced on the server, not just hidden in the interface." action={<Button onClick={() => setOpen(true)}><UserPlus size={16} /> Add employee</Button>} />

      <Card className="mb-6 p-4 bg-amber-50 border-amber-200 flex items-start gap-3">
        <ShieldAlert size={20} className="text-amber-600 shrink-0 mt-0.5" />
        <p className="text-sm text-amber-800">
          <strong>Roles control what each employee can do:</strong> cashiers process sales, inventory managers handle stock, accountants view financial reports, and only owners control subscriptions and business settings.
        </p>
      </Card>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : members.length === 0 ? (
        <Card><EmptyState title="No employees yet" message="Add cashiers, inventory managers and accountants to work with you." /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Employee</th>
                  <th className="px-5 py-3 font-medium">Role</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3">
                      <p className="font-medium text-ink-900">{m.full_name ?? m.email}</p>
                      <p className="text-xs text-ink-500">{m.email}</p>
                    </td>
                    <td className="px-5 py-3">
                      <Select value={m.role} onChange={(e) => changeRole(m, e.target.value as Role)} disabled={m.role === 'owner'} className="w-44">
                        {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                      </Select>
                    </td>
                    <td className="px-5 py-3"><Badge value={m.status} /></td>
                    <td className="px-5 py-3 text-right">
                      {m.role !== 'owner' && (
                        <Button variant="secondary" size="sm" onClick={() => toggleStatus(m)}>
                          {m.status === 'suspended' ? 'Restore access' : 'Revoke access'}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card className="mt-6">
        <div className="p-5">
          <h3 className="font-semibold text-ink-900 mb-3">Role permissions</h3>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {ROLES.map((r) => (
              <div key={r.value} className="border border-border rounded-lg p-3">
                <p className="font-medium text-ink-900">{r.label}</p>
                <p className="text-xs text-ink-500 mt-1">{r.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Modal open={open} onClose={() => setOpen(false)} title="Add employee">
        <form onSubmit={invite} className="space-y-4">
          <Field label="Full name"><Input value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} placeholder="e.g. Peter Mwangi" /></Field>
          <Field label="Email address"><Input type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="employee@email.com" /></Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {ROLES.filter((r) => r.value !== 'owner').map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={saving}>{saving ? 'Adding…' : 'Add employee'}</Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
