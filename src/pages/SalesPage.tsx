import { useMemo, useState } from 'react'
import { Eye, Printer, Download, Search, FileText } from 'lucide-react'
import { Card, PageHeader, Button, Input, Select, Modal, Badge, EmptyState, Skeleton } from '@/components/ui'
import { useSales, fetchSaleDetail } from '@/hooks/useSales'
import { useAppStore } from '@/store/appStore'
import { formatKES, formatDateTime, toCSV, downloadFile } from '@/lib/format'

export function SalesPage() {
  const business = useAppStore((s) => s.business)
  const { sales, loading } = useSales()
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [documentType, setDocumentType] = useState<'receipt' | 'statement'>('receipt')
  const [detail, setDetail] = useState<{ sale: Record<string, unknown>; items: Record<string, unknown>[]; payments: Record<string, unknown>[] } | null>(null)

  const filtered = useMemo(() => {
    let list = sales
    if (status !== 'all') list = list.filter((s) => s.payment_status === status)
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter((s) => s.receipt_number.toLowerCase().includes(q))
    }
    return list
  }, [sales, search, status])

  async function view(id: number, type: 'receipt' | 'statement' = 'receipt') {
    setDocumentType(type)
    const d = await fetchSaleDetail(id)
    setDetail(d as unknown as typeof detail)
  }

  function exportCSV() {
    downloadFile('sales.csv', toCSV(filtered.map((s) => ({
      Receipt: s.receipt_number, Date: s.sale_date, Subtotal: s.subtotal, Discount: s.discount_amount,
      Tax: s.tax_amount, Total: s.total, Paid: s.amount_paid, Outstanding: s.outstanding_balance, Status: s.payment_status,
    }))))
  }

  return (
    <div>
      <PageHeader title="Sales" subtitle="Complete transaction history. Sales records are never deleted." action={<Button variant="secondary" onClick={exportCSV}><Download size={16} /> Export CSV</Button>} />

      <Card className="mb-4 p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-2.5 text-ink-500" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search receipt number…" className="pl-9" />
        </div>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="sm:w-48">
          <option value="all">All statuses</option>
          <option value="paid">Paid</option>
          <option value="partial">Partially paid</option>
          <option value="unpaid">Unpaid / credit</option>
        </Select>
      </Card>

      {loading ? (
        <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : filtered.length === 0 ? (
        <Card><EmptyState title="No sales found" message="Completed sales from the Point of Sale will appear here." /></Card>
      ) : (
        <Card>
          <div className="overflow-x-auto">
            <table className="w-full min-w-max text-sm">
              <thead>
                <tr className="text-left text-ink-500 border-b border-border">
                  <th className="px-5 py-3 font-medium">Receipt</th>
                  <th className="px-5 py-3 font-medium">Date</th>
                  <th className="px-5 py-3 font-medium text-right">Total</th>
                  <th className="px-5 py-3 font-medium text-right">Paid</th>
                  <th className="px-5 py-3 font-medium text-right">Outstanding</th>
                  <th className="px-5 py-3 font-medium">Status</th>
                  <th className="px-5 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s) => (
                  <tr key={s.id} className="border-b border-border last:border-0 hover:bg-surface">
                    <td className="px-5 py-3 font-medium text-ink-900">{s.receipt_number}</td>
                    <td className="px-5 py-3 text-ink-500">{formatDateTime(s.sale_date)}</td>
                    <td className="px-5 py-3 text-right font-medium">{formatKES(s.total)}</td>
                    <td className="px-5 py-3 text-right">{formatKES(s.amount_paid)}</td>
                    <td className="px-5 py-3 text-right">{Number(s.outstanding_balance) > 0 ? formatKES(s.outstanding_balance) : '—'}</td>
                    <td className="px-5 py-3"><Badge value={s.payment_status} /></td>
                    <td className="px-5 py-3">
                      <div className="flex justify-end gap-1">
                        <button onClick={() => view(s.id)} className="p-1.5 rounded hover:bg-surface text-ink-700" title="View receipt"><Eye size={16} /></button>
                        <button onClick={() => view(s.id, 'statement')} className="p-1.5 rounded hover:bg-surface text-ink-700" title="View sales statement" aria-label={`View sales statement for ${s.receipt_number}`}><FileText size={16} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`${documentType === 'statement' ? 'Sales statement' : 'Receipt'} ${detail ? String(detail.sale.receipt_number) : ''}`}>
        {detail && (
          <div>
            <div id="receipt-print" className="border border-border rounded-lg p-4 text-sm space-y-1">
              <p className="font-bold text-center text-base">{business?.name}</p>
              {documentType === 'statement' && <div className="text-center"><p className="text-lg font-bold">SALES STATEMENT</p><p className="text-xs text-ink-500">Commercial record of a posted sale — not a fiscal or tax invoice.</p></div>}
              <p className="text-center text-ink-500">{business?.location ?? ''} · {business?.phone ?? ''}</p>
              <p className="text-center text-ink-500">Receipt: {String(detail.sale.receipt_number)} · {formatDateTime(String(detail.sale.sale_date))}</p>
              <hr className="border-border my-2" />
              {detail.items.map((it, i) => (
                <div key={i} className="flex justify-between">
                  <span>{String(it.product_name)} × {String(it.quantity)}</span>
                  <span>{formatKES(Number(it.line_total))}</span>
                </div>
              ))}
              <hr className="border-border my-2" />
              <div className="flex justify-between"><span>Subtotal</span><span>{formatKES(Number(detail.sale.subtotal))}</span></div>
              <div className="flex justify-between"><span>Discount</span><span>-{formatKES(Number(detail.sale.discount_amount))}</span></div>
              <div className="flex justify-between"><span>Tax</span><span>{formatKES(Number(detail.sale.tax_amount))}</span></div>
              <div className="flex justify-between font-bold"><span>Total</span><span>{formatKES(Number(detail.sale.total))}</span></div>
              <div className="flex justify-between"><span>Paid</span><span>{formatKES(Number(detail.sale.amount_paid))}</span></div>
              {Number(detail.sale.outstanding_balance) > 0 && <div className="flex justify-between text-red-600"><span>Outstanding</span><span>{formatKES(Number(detail.sale.outstanding_balance))}</span></div>}
              <div className="mt-2">{detail.payments.map((p, i) => <p key={i} className="text-ink-500 capitalize">{String(p.method)}: {formatKES(Number(p.amount))}{p.reference ? ` (${String(p.reference)})` : ''}</p>)}</div>
              <p className="text-center text-ink-500 mt-2">{business?.receipt_footer ?? 'Thank you for shopping with us!'}</p>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="secondary" onClick={() => window.print()}><Printer size={16} /> {documentType === 'statement' ? 'Print / save PDF' : 'Print receipt'}</Button>
              <Button onClick={() => setDetail(null)}>Close</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
