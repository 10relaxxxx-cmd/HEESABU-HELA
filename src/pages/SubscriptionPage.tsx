import { useCallback, useEffect, useRef, useState } from 'react'
import { CreditCard, Smartphone, CheckCircle2, Loader2, AlertTriangle, Clock } from 'lucide-react'
import { Card, CardHeader, PageHeader, Button, Input, Field, Badge, Skeleton } from '@/components/ui'
import { api } from '@/lib/api'
import { useAppStore, daysLeft, isRestricted, subscriptionRestrictionMessage } from '@/store/appStore'
import { useToast } from '@/components/Toast'
import { formatKES, formatDate } from '@/lib/format'
import type { EntityId, Plan, Subscription } from '@/lib/types'

interface PaymentRecord {
  id: number
  amount_kes: number
  method: string
  status: string
  mpesa_receipt_number: string | null
  created_at: string
  simulated?: boolean | null
}

interface PaymentStartResponse {
  paymentId: number
  checkoutRequestId: string | null
  status: string
  simulated: boolean | null
  initiationUnknown?: boolean
}

export function SubscriptionPage() {
  const subscription = useAppStore((s) => s.subscription)
  const currentPlan = useAppStore((s) => s.plan)
  const restrictionReason = useAppStore((s) => s.restrictionReason)
  const setSubscription = useAppStore((s) => s.setSubscription)
  const setRestrictionReason = useAppStore((s) => s.setRestrictionReason)
  const toast = useToast()

  const [plans, setPlans] = useState<Plan[]>([])
  const [selectedPlan, setSelectedPlan] = useState<EntityId | ''>('')
  const [phone, setPhone] = useState('')
  const [paying, setPaying] = useState(false)
  const [payments, setPayments] = useState<PaymentRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [paymentState, setPaymentState] = useState<'idle' | 'pending' | 'completed' | 'failed' | 'unavailable'>('idle')
  const [paymentSimulated, setPaymentSimulated] = useState<boolean | null>(null)
  const [paymentMessage, setPaymentMessage] = useState('')
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    const [p, sub] = await Promise.all([
      api.get<Plan[]>('/plans'),
      api.get<{ subscription: Subscription | null; payments: PaymentRecord[]; restrictionReason: string | null }>('/subscription'),
    ])
    setPlans(p)
    setPayments(sub.payments)
    setSubscription(sub.subscription)
    setRestrictionReason(sub.restrictionReason)
    setLoading(false)
  }, [setRestrictionReason, setSubscription])

  useEffect(() => { refresh() }, [refresh])

  useEffect(() => {
    if (currentPlan && selectedPlan === '') setSelectedPlan(currentPlan.id)
  }, [currentPlan, selectedPlan])

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current) }, [])

  const chosen = plans.find((p) => p.id === selectedPlan)
  const left = daysLeft(subscription)
  const restricted = isRestricted(subscription)

  // The backend starts the STK request and activates plans only after its
  // server-side confirmation; non-production may use the existing simulator.
  async function payWithMpesa() {
    if (!chosen) return
    const clean = phone.replace(/\s/g, '')
    if (!/^(\+?254|0)7\d{8}$/.test(clean)) { toast('error', 'Enter a valid Kenyan M-Pesa number, e.g. 0712345678.'); return }
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = null
    setPaying(true)
    setPaymentState('pending')
    setPaymentMessage('Starting payment request…')
    try {
      const started = await api.post<PaymentStartResponse>('/subscription/pay', { planId: chosen.id, phoneNumber: clean })
      setPaymentSimulated(started.simulated)
      setPaymentMessage(started.initiationUnknown
        ? 'The server could not confirm whether the STK request reached Daraja. The payment remains pending; do not retry until its status is resolved.'
        : started.simulated
          ? 'Development simulator only: no real STK request or M-Pesa charge was made.'
          : 'Payment request initiated. This is not confirmation of payment; waiting for server verification.')
      let attempts = 0
      let checking = false
      pollRef.current = setInterval(async () => {
        if (checking) return
        checking = true
        attempts++
        try {
          const payment = await api.get<PaymentRecord>(`/subscription/payments/${started.paymentId}`)
          setPayments((current) => [
            payment,
            ...current.filter((record) => record.id !== payment.id),
          ].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id))
          if (payment.simulated !== undefined) setPaymentSimulated(payment.simulated)
          if (payment.status === 'completed' || payment.status === 'failed') {
            if (pollRef.current) clearInterval(pollRef.current)
            pollRef.current = null
            setPaying(false)
            setPaymentState(payment.status)
            if (payment.status === 'completed') {
              setPaymentMessage(payment.simulated
                ? 'Development simulation completed. No real M-Pesa payment was made.'
                : `Payment confirmed by the server${payment.mpesa_receipt_number ? ` (receipt ${payment.mpesa_receipt_number})` : ''}.`)
              toast('success', payment.simulated
                ? 'Development simulation completed; no real M-Pesa payment was made.'
                : `Payment confirmed by the server${payment.mpesa_receipt_number ? ` — receipt ${payment.mpesa_receipt_number}` : ''}.`)
              await refresh()
            } else {
              setPaymentMessage('Payment failed. The subscription was not activated.')
              toast('error', 'Payment failed. The subscription was not activated.')
            }
          } else if (attempts > 15) {
            if (pollRef.current) clearInterval(pollRef.current)
            pollRef.current = null
            setPaying(false)
            setPaymentState('pending')
            setPaymentMessage('No final result has been confirmed yet. The payment remains pending; check its history before trying again.')
          }
        } catch {
          if (attempts > 15) {
            if (pollRef.current) clearInterval(pollRef.current)
            pollRef.current = null
            setPaying(false)
            setPaymentState('pending')
            setPaymentMessage('Payment status is temporarily unavailable. No successful payment has been confirmed; check payment history before retrying.')
          }
        } finally {
          checking = false
        }
      }, 1500)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not start the payment request.'
      setPaymentState('unavailable')
      setPaymentSimulated(null)
      setPaymentMessage(`${message} No payment was confirmed.`)
      toast('error', message)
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
                  {subscription?.status === 'active' && !restricted && <span>Active until {formatDate(subscription.current_period_end)}</span>}
                  {restricted && <span className="flex items-center gap-1 text-red-600"><AlertTriangle size={14} /> {subscriptionRestrictionMessage(restrictionReason)}</span>}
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
                  Payment availability depends on server configuration. When Daraja STK is enabled, approve the prompt on your phone.
                  The development simulator sends no M-Pesa request and makes no real charge. Your subscription activates only after server confirmation.
                </p>
                <Field label="M-Pesa phone number">
                  <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" inputMode="tel" />
                </Field>
                <div className="flex justify-between text-sm border-t border-border pt-3">
                  <span className="text-ink-500">Amount due</span>
                  <span className="font-bold text-ink-900">{formatKES(chosen?.monthly_price_kes ?? 0)}</span>
                </div>
                <Button className="w-full" size="lg" disabled={paying || !chosen} onClick={payWithMpesa}>
                  {paying
                    ? <><Loader2 size={18} className="animate-spin" /> {paymentSimulated === true ? 'Running development simulation…' : 'Checking payment status…'}</>
                    : <><Smartphone size={18} /> Pay {formatKES(chosen?.monthly_price_kes ?? 0)} with M-Pesa</>}
                </Button>
                {paymentState !== 'idle' && (
                  <p role="status" aria-live="polite" className={`text-sm ${
                    paymentState === 'failed' || paymentState === 'unavailable'
                      ? 'text-red-700'
                      : paymentState === 'completed'
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                  }`}>
                    {paymentMessage}
                    {paymentState === 'pending' && paymentSimulated === null && !paymentMessage && 'Payment status is pending.'}
                  </p>
                )}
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
