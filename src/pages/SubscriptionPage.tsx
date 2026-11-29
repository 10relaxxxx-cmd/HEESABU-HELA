import { useCallback, useEffect, useRef, useState } from 'react'
import { CreditCard, Smartphone, CheckCircle2, Loader2, AlertTriangle, Clock } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, Input, Field, Badge, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore, daysLeft, isRestricted } from '@/store/appStore'
import { useToast } from '@/components/Toast'
import { formatKES, formatDate } from '@/lib/format'
import type { EntityId, Plan } from '@/lib/types'

interface PaymentRecord {
  id: number
  amount_kes: number
  method: string
  status: string
  mpesa_receipt_number: string | null
  created_at: string
}

export function SubscriptionPage() {
  const subscription = useAppStore((s) => s.subscription)
  const currentPlan = useAppStore((s) => s.plan)
  const toast = useToast()

  const [plans, setPlans] = useState<Plan[]>([])
  const [selectedPlan, setSelectedPlan] = useState<EntityId | ''>('')
  const [phone, setPhone] = useState('')
  const [paying, setPaying] = useState(false)
  const [payments, setPayments] = useState<PaymentRecord[]>([])
  const [loading, setLoading] = useState(true)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    const [p, sub] = await Promise.all([
      api.get<Plan[]>('/plans'),
      api.get<{ payments: PaymentRecord[] }>('/subscription'),
    ])
    setPlans(p)
    setPayments(sub.payments)
    setLoading(false)
  }, [])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (currentPlan && selectedPlan === '') setSelectedPlan(currentPlan.id)
  }, [currentPlan, selectedPlan])

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current) }, [])

  const chosen = plans.find((p) => p.id === selectedPlan)
  const left = daysLeft(subscription)
  const restricted = isRestricted(subscription)

  /**
   * M-Pesa payment flow (simulated Daraja in this deployment):
   * 1. Frontend calls POST /api/subscription/pay with plan + phone.
   * 2. Backend creates a pending payment row and "sends" the STK Push.
   * 3. Backend confirms payment (simulated callback) and activates the plan.
   * 4. Frontend polls payment status until completed.
   * The subscription is only ever activated by the backend.
   */
  async function payWithMpesa() {
    if (!chosen) return
    const clean = phone.replace(/\s/g, '')
    if (!/^(\+?254|0)7\d{8}$/.test(clean)) { toast('error', 'Enter a valid Kenyan M-Pesa number, e.g. 0712345678.'); return }
    setPaying(true)
    try {
      await api.post('/subscription/pay', { planId: chosen.id, phoneNumber: clean })
      toast('success', 'STK Push sent! Check your phone and enter your M-Pesa PIN to complete payment.')
      // Poll until the backend confirms the payment.
      let attempts = 0
      pollRef.current = setInterval(async () => {
        attempts++
        const sub = await api.get<{ payments: PaymentRecord[] }>('/subscription')
        setPayments(sub.payments)
        const latest = sub.payments[0]
        if (latest?.status === 'completed') {
          if (pollRef.current) clearInterval(pollRef.current)
          setPaying(false)
          toast('success', `Payment confirmed! M-Pesa receipt ${latest.mpesa_receipt_number ?? ''}. Your ${chosen.name} plan is now active.`)
          window.location.reload()
        } else if (attempts > 15) {
          if (pollRef.current) clearInterval(pollRef.current)
          setPaying(false)
          toast('error', 'Payment is taking longer than expected. Check your payment history below.')
        }
      }, 1500)
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not initiate M-Pesa payment.')
      setPaying(false)
    }
  }

  return (
    <div>
      <PageHeader title="Subscription" subtitle="Manage your HESABU HELA plan and pay securely with M-Pesa." />

      {loading ? (
        <div className="space-y-4">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
      ) : (
        <>
          <Card className={`mb-6 p-5 ${restricted ? 'border-red-300 bg-red-50/50' : ''}`}>
            <div className="flex flex-wrap items-center gap-4">
              <div className="w-12 h-12 rounded-xl bg-brand-600 text-white flex items-center justify-center"><CreditCard size={24} /></div>
              <div className="flex-1 min-w-52">
                <p className="font-semibold text-ink-900 text-lg">{currentPlan?.name ?? 'No plan'} plan</p>
                <p className="text-sm text-ink-500">
                  {subscription?.status === 'trial' && left !== null && (
                    <span className="flex items-center gap-1"><Clock size={14} /> Free trial — {left} day{left === 1 ? '' : 's'} remaining (ends {formatDate(subscription.trial_ends_at)})</span>
                  )}
                  {subscription?.status === 'active' && <span>Active until {formatDate(subscription.current_period_end)}</span>}
                  {restricted && <span className="flex items-center gap-1 text-red-600"><AlertTriangle size={14} /> Expired — you are in restricted mode. Your data is preserved; renew to restore full access.</span>}
                </p>
              </div>
              <Badge value={subscription?.status ?? 'trial'} />
            </div>
          </Card>

          <div className="grid lg:grid-cols-2 gap-6 mb-6">
            <Card>
              <CardHeader title="Choose a plan" />
              <div className="p-5 space-y-3">
                {plans.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => setSelectedPlan(p.id)}
                    className={`w-full text-left border rounded-xl p-4 transition-colors ${selectedPlan === p.id ? 'border-brand-600 bg-brand-50 ring-1 ring-brand-600' : 'border-border hover:border-brand-300'}`}
                  >
                    <div className="flex items-center justify-between">
                      <p className="font-semibold text-ink-900">{p.name}</p>
                      {selectedPlan === p.id && <CheckCircle2 size={18} className="text-brand-600" />}
                    </div>
                    <p className="text-lg font-bold mt-1">{formatKES(p.monthly_price_kes)}<span className="text-sm font-normal text-ink-500">/month</span></p>
                    <p className="text-xs text-ink-500 mt-1">
                      {p.description} · {p.max_users >= 999 ? 'Unlimited users' : `Up to ${p.max_users} user${p.max_users === 1 ? '' : 's'}`}
                      {' · '}{p.max_branches >= 999 ? 'Unlimited branches' : `${p.max_branches} branch${p.max_branches === 1 ? '' : 'es'}`}
                      {' · '}{p.support_level === 'email' ? 'Email' : p.support_level === 'chat' ? 'Priority chat' : 'Dedicated'} support
                    </p>
                    {(() => {
                      let feats: string[] = []
                      if (p.features) { try { const j = JSON.parse(p.features); if (Array.isArray(j)) feats = j } catch { /* ignore */ } }
                      if (!feats.length) return null
                      return (
                        <ul className="mt-2.5 space-y-1">
                          {feats.slice(0, 6).map((f) => (
                            <li key={f} className="flex items-start gap-1.5 text-xs text-ink-600">
                              <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-brand-600" /> {f}
                            </li>
                          ))}
                        </ul>
                      )
                    })()}
                  </button>
                ))}
              </div>
            </Card>

            <Card>
              <CardHeader title="Pay with M-Pesa" />
              <div className="p-5 space-y-4">
                <p className="text-sm text-ink-700">
                  You will receive an STK Push prompt on your phone. Enter your M-Pesa PIN to confirm.
                  Your subscription activates only after payment is confirmed by the server — never from this screen.
                </p>
                <Field label="M-Pesa phone number">
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" inputMode="tel" />
                </Field>
                <div className="flex justify-between text-sm border-t border-border pt-3">
                  <span className="text-ink-500">Amount due</span>
                  <span className="font-bold text-ink-900">{formatKES(chosen?.monthly_price_kes ?? 0)}</span>
                </div>
                <Button className="w-full" size="lg" disabled={paying || !chosen} onClick={payWithMpesa}>
                  {paying ? <><Loader2 size={18} className="animate-spin" /> Waiting for M-Pesa confirmation…</> : <><Smartphone size={18} /> Pay {formatKES(chosen?.monthly_price_kes ?? 0)} with M-Pesa</>}
                </Button>
                <p className="text-xs text-ink-500">
                  Customer-initiated payments only. No automatic recurring deductions. Keep your M-Pesa receipt number for support queries.
                </p>
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title="Payment history" />
            {payments.length === 0 ? (
              <p className="p-5 text-sm text-ink-500">No subscription payments yet. Payments made with M-Pesa will appear here with their Safaricom receipt numbers.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-ink-500 border-b border-border">
                      <th className="px-5 py-3 font-medium">Date</th>
                      <th className="px-5 py-3 font-medium">Method</th>
                      <th className="px-5 py-3 font-medium">M-Pesa receipt</th>
                      <th className="px-5 py-3 font-medium text-right">Amount</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id} className="border-b border-border last:border-0 hover:bg-surface">
                        <td className="px-5 py-3 text-ink-500">{formatDate(p.created_at)}</td>
                        <td className="px-5 py-3 capitalize">{p.method}</td>
                        <td className="px-5 py-3 font-mono text-xs">{p.mpesa_receipt_number ?? '—'}</td>
                        <td className="px-5 py-3 text-right font-medium">{formatKES(p.amount_kes)}</td>
                        <td className="px-5 py-3"><Badge value={p.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  )
}
