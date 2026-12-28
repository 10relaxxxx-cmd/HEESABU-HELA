import { useEffect, useMemo, useRef, useState } from 'react'
import { Search, Barcode, Minus, Plus, Trash2, UserPlus, Banknote, Smartphone, HandCoins, CheckCircle2, Printer, ShoppingCart } from 'lucide-react'
import { Card, Button, Input, Select, Modal, EmptyState, Skeleton } from '@/components/ui'
import { useProducts } from '@/hooks/useProducts'
import { useCustomers, createCustomer } from '@/hooks/useCustomers'
import { completeSale, fetchSaleDetail, type CartItem, type PaymentInput } from '@/hooks/useSales'
import { useAppStore } from '@/store/appStore'
import { useToast } from '@/components/Toast'
import { ApiError, api } from '@/lib/api'
import { readCashIntent, saveCashIntent, removeCashIntent, type CashIntent } from '@/lib/cash-outbox'
import { isRestricted } from '@/store/appStore'
import { formatKES } from '@/lib/format'

export function POSPage() {
  const business = useAppStore((s) => s.business)
  const activeBranchId = useAppStore((s) => s.activeBranchId)
  const profile = useAppStore((s) => s.profile)
  const membership = useAppStore((s) => s.membership)
  const subscription = useAppStore((s) => s.subscription)
  const restrictionReason = useAppStore((s) => s.restrictionReason)
  const scope = business && profile && activeBranchId != null
    ? JSON.stringify([business.id, profile.id, String(activeBranchId)]) : null
  const [offlineLeaseUntil] = useState(() => Date.now() + 30 * 60_000)
  const canQueue = !!scope && !!membership && membership.status === 'active' && ['owner','admin','manager','cashier'].includes(membership.role)
    && !isRestricted(subscription) && !restrictionReason
  const toast = useToast()
  const { products, categories, loading, error, refresh } = useProducts(activeBranchId)
  const { customers, refresh: refreshCustomers } = useCustomers()

  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [cart, setCart] = useState<CartItem[]>([])
  const [customerId, setCustomerId] = useState<number | ''>('')
  const [discountTotal, setDiscountTotal] = useState(0)
  const [payMethod, setPayMethod] = useState<'cash' | 'mpesa' | 'credit'>('cash')
  const [amountReceived, setAmountReceived] = useState('')
  const [mpesaRef, setMpesaRef] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [pending, setPending] = useState<CashIntent | null>(null)
  const [outboxReady, setOutboxReady] = useState(false)
  const [syncMessage, setSyncMessage] = useState('')
  const scopeRef = useRef(scope)
  useEffect(() => { scopeRef.current = scope }, [scope])
  const checkoutLock = useRef(false)
  const nonCashAttempt = useRef<{fingerprint: string; key: string} | null>(null)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  useEffect(() => {
    let active = true
    setPending(null); setOutboxReady(false); setSyncMessage('')
    if (scope) readCashIntent(scope).then(intent => {
      if (active) { setPending(intent ?? null); setOutboxReady(true) }
    }).catch(() => { if (active) setSyncMessage('Local sale recovery storage is unavailable.') })
    return () => { active = false }
  }, [scope])
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<{ sale: Record<string, unknown>; items: Record<string, unknown>[]; payments: Record<string, unknown>[] } | null>(null)
  const [showCustomerModal, setShowCustomerModal] = useState(false)
  const [newCust, setNewCust] = useState({ name: '', phone: '' })
  const [scanOpen, setScanOpen] = useState(false)
  const cartRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)

  const activeProducts = products.filter((p) => p.is_active)

  const filtered = useMemo(() => {
    let list = activeProducts
    if (category !== 'all') list = list.filter((p) => p.category_id === Number(category))
    if (search.trim()) {
      const q = search.toLowerCase()
      list = list.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || (p.barcode ?? '').includes(q))
    }
    return list
  }, [activeProducts, search, category])

  const subtotal = cart.reduce((s, i) => s + i.quantity * i.unit_price, 0)
  const taxTotal = cart.reduce((s, i) => {
    const p = activeProducts.find((x) => x.id === i.product_id)
    return s + i.quantity * i.unit_price * ((Number(p?.tax_rate ?? 0)) / 100)
  }, 0)
  const total = Math.max(0, subtotal - discountTotal + taxTotal)
  const received = Number(amountReceived) || 0
  const change = payMethod === 'cash' ? received - total : 0
  const cartCount = cart.reduce((s, i) => s + i.quantity, 0)

  function addToCart(productId: number) {
    const p = activeProducts.find((x) => x.id === productId)
    if (!p || Number(p.stock_quantity) < 1 || pending || busy) return
    setCart((c) => {
      const existing = c.find((i) => i.product_id === productId)
      if (existing) {
        if (existing.quantity + 1 > Number(p.stock_quantity)) { toast('error', `Only ${p.stock_quantity} in stock.`); return c }
        return c.map((i) => i.product_id === productId ? { ...i, quantity: i.quantity + 1 } : i)
      }
      return [...c, { product_id: p.id, name: p.name, sku: p.sku, quantity: 1, unit_price: Number(p.selling_price), discount_amount: 0, stock: Number(p.stock_quantity) }]
    })
  }

  function scanBarcode(code: string) {
    const p = activeProducts.find((x) => x.barcode === code || x.sku === code)
    if (p) { addToCart(p.id); toast('success', `${p.name} added to cart.`); setScanOpen(false) }
    else toast('error', 'Barcode not found. Check the product catalogue.')
  }

  // Camera barcode scanning (BarcodeDetector where supported)
  useEffect(() => {
    if (!scanOpen) return
    let cancelled = false
    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play()
        }
        const detector = (window as unknown as { BarcodeDetector?: new (o: object) => { detect: (s: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector
        if (detector && videoRef.current) {
          const bd = new detector({ formats: ['ean_13', 'ean_8', 'code_128', 'upc_a', 'upc_e'] })
          const loop = async () => {
            if (cancelled || !videoRef.current) return
            try {
              const codes = await bd.detect(videoRef.current)
              if (codes.length) { scanBarcode(codes[0].rawValue); return }
            } catch { /* keep trying */ }
            setTimeout(loop, 500)
          }
          loop()
        }
      } catch {
        toast('error', 'Camera unavailable. You can still type the barcode manually.')
      }
    }
    start()
    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanOpen])

  function resetCart() {
    setCart([]); setDiscountTotal(0); setAmountReceived(''); setMpesaRef(''); setCustomerId('')
  }

  async function syncCash(intent: CashIntent) {
    // Explicit sync only, after a fresh authenticated context check. No cached session or
    // background sync is used. A lost response can be retried with the same immutable key.
    const boot = await api.get<{business: {id: string | number}; profile: {id: string | number}; membership: {role: string; status: string}; restricted: boolean; restrictionReason: string | null; branches: {id: string | number}[]}>('/bootstrap')
    const confirmedScope = JSON.stringify([boot.business?.id, boot.profile?.id, String(intent.branchId)])
    if (scopeRef.current !== intent.scope || confirmedScope !== intent.scope || boot.restricted || boot.restrictionReason ||
        boot.membership?.status !== 'active' || !['owner','admin','manager','cashier'].includes(boot.membership?.role) ||
        !boot.branches?.some(b => String(b.id) === String(intent.branchId))) {
      throw new Error('Reconnect with the original authorised business, user and branch to reconcile this sale.')
    }
    const response = await api.post<{saleId: number}>('/sales/checkout', {
      branchId: intent.branchId, customerId: null, items: intent.items,
      payments: [{method: 'cash', amount: intent.amount}], discountTotal: intent.discountTotal,
      paymentStatus: 'paid', idempotencyKey: intent.idempotencyKey,
    })
    if (!Number.isSafeInteger(Number(response.saleId)) || Number(response.saleId) < 1) throw new Error('Unconfirmed checkout response.')
    // Clear the intent once the sale is confirmed, even if optional receipt retrieval fails.
    await removeCashIntent(intent)
    if (scopeRef.current !== intent.scope) return
    setPending(null); setSyncMessage(''); resetCart()
    toast('success', 'Cash sale confirmed by server.')
    void refresh()
    try { setReceipt(await fetchSaleDetail(response.saleId)) }
    catch { toast('error', 'Sale saved. Retrieve its receipt from Sales when connected.') }
  }

  async function retryCash() {
    if (!pending || !online || checkoutLock.current) return
    checkoutLock.current = true; setBusy(true)
    try { await syncCash(pending) }
    catch (error) {
      setSyncMessage(error instanceof ApiError && error.status < 500
        ? 'Server could not confirm this sale: ' + error.message + ' — keep this record for reconciliation.'
        : 'Sale still pending. Retry when connected; do not enter the same sale again.')
    } finally { checkoutLock.current = false; setBusy(false) }
  }

  async function checkout() {
    if (!business || cart.length === 0 || checkoutLock.current || pending || !activeBranchId || !canQueue || !outboxReady) return
    if (payMethod === 'credit' && !customerId) { toast('error', 'Select a customer for credit sales.'); return }
    if (payMethod === 'cash' && received < total) { toast('error', 'Amount received is less than the total.'); return }
    if (payMethod === 'mpesa' && !mpesaRef.trim()) { toast('error', 'Enter the M-Pesa transaction reference.'); return }
    const recoverable = payMethod === 'cash' && customerId === ''
    if (loading || error) { toast('error', 'Load the selected branch catalogue before taking payment.'); return }
    if (!online && !recoverable) { toast('error', 'Offline mode supports walk-in cash only. Reconnect for M-Pesa or credit.'); return }
    if (recoverable && (!canQueue || !outboxReady || !scope || total <= 0 || (!online && Date.now() > offlineLeaseUntil))) { toast('error', 'Cash sale recovery requires an authorised session and available local storage.'); return }
    checkoutLock.current = true; setBusy(true)
    const payments: PaymentInput[] = payMethod === 'credit'
      ? []
      : [{ method: payMethod, amount: total, reference: payMethod === 'mpesa' ? mpesaRef : undefined }]
    try {
      if (recoverable && scope) {
        // Recheck scope after user interaction before writing the durable intent.
        if (scopeRef.current !== scope) throw new Error('Business context changed.')
        const intent: CashIntent = {
          scope, branchId: activeBranchId, createdAt: Date.now(), idempotencyKey: crypto.randomUUID(),
          items: cart.map(({product_id, quantity, discount_amount}) => ({product_id, quantity, discount_amount})),
          amount: total, discountTotal,
        }
        await saveCashIntent(intent)
        setPending(intent); resetCart()
        if (!online) {
          setSyncMessage('Cash collected locally; sale is not posted. Reconnect and confirm.'); return
        }
        try { await syncCash(intent) }
        catch (error) {
          setSyncMessage(error instanceof ApiError && error.status < 500
            ? 'Server could not confirm this sale: ' + error.message + ' — preserve for reconciliation.'
            : 'Sale pending. Retry when connected; do not enter it again.')
        }
        return
      }
      const fingerprint = JSON.stringify([scope, customerId, cart, payments, discountTotal])
      if (nonCashAttempt.current?.fingerprint !== fingerprint) {
        nonCashAttempt.current = { fingerprint, key: crypto.randomUUID() }
      }
      const saleId = await completeSale({
        branchId: activeBranchId,
        customerId: customerId === '' ? null : Number(customerId),
        items: cart, payments, discountTotal, idempotencyKey: nonCashAttempt.current.key,
      })
      nonCashAttempt.current = null
      resetCart(); toast('success', 'Sale completed.'); void refresh()
      try { setReceipt(await fetchSaleDetail(saleId)) }
      catch { toast('error', 'Sale saved. Retrieve the receipt from Sales.') }
    } catch (err) {
      if (recoverable && scope) {
        try { setPending(await readCashIntent(scope) ?? null) } catch { /* preserve existing state */ }
      }
      toast('error', err instanceof Error ? err.message : 'Checkout failed. Check Sales before retrying.')
    } finally { checkoutLock.current = false; setBusy(false) }
  }

  async function quickAddCustomer() {
    if (!newCust.name.trim() || !online) return
    try {
      const c = await createCustomer({ name: newCust.name, phone: newCust.phone || null })
      setCustomerId(c.id)
      setShowCustomerModal(false)
      setNewCust({ name: '', phone: '' })
      refreshCustomers()
      toast('success', 'Customer added.')
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not add customer.')
    }
  }

  return (
    <div className="pb-20 lg:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h1 className="text-[26px] leading-8 font-bold tracking-tight text-ink-900">Point of Sale</h1>
          <p className="text-sm text-ink-500 mt-0.5">Scan, tap, check out — fast enough for a busy shop.</p>
        </div>
        <Button variant="secondary" onClick={() => setScanOpen(true)}><Barcode size={17} /> Scan barcode</Button>
      </div>

      {!online && <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Offline: loaded stock and prices are provisional. Only walk-in cash intents can be saved; reconnect to post them. Keep this session open. Offline capture closes after 30 minutes on this page.</div>}
      {(pending || syncMessage) && <div role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm space-y-2">
        {pending && <p className="font-semibold">Unconfirmed cash sale · {formatKES(pending.amount)} · {pending.items.length} item lines</p>}
        <p>{syncMessage || 'A previously saved cash sale needs confirmation.'}</p>
        {pending && <Button disabled={!online || busy || !canQueue} onClick={retryCash}>{busy ? 'Confirming…' : 'Confirm pending sale with server'}</Button>}
      </div>}
      <div className="grid lg:grid-cols-3 gap-5 items-start">
        {/* Product grid */}
        <Card className="lg:col-span-2 flex flex-col overflow-hidden">
          <div className="p-4 border-b border-border flex flex-col sm:flex-row gap-3 bg-ink-50/40">
            <div className="relative flex-1">
              <Search size={17} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-400" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search POS products" placeholder="Search products or type barcode…" className="pl-10 h-11 bg-white" />
            </div>
            <Select aria-label="Filter product categories" value={category} onChange={(e) => setCategory(e.target.value)} className="sm:w-52 h-11 bg-white">
              <option value="all">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          <div className="p-3 sm:p-4 overflow-y-auto max-h-[50dvh] lg:max-h-[calc(100dvh-280px)]">
            {loading ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
            ) : error ? (
              <EmptyState title="Could not load products" message="Check your connection and try again." action={<Button variant="secondary" onClick={refresh}>Retry</Button>} />
            ) : filtered.length === 0 ? (
              <EmptyState title={activeProducts.length ? "No matching products" : "No products available"} message={activeProducts.length ? "Try another search or category." : "Add products to your catalogue first."} action={activeProducts.length ? <Button variant="secondary" onClick={() => { setSearch(''); setCategory('all') }}>Clear filters</Button> : undefined} />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {filtered.map((p) => {
                  const out = Number(p.stock_quantity) <= 0
                  const low = !out && Number(p.stock_quantity) <= Number(p.min_stock_level)
                  return (
                    <button
                      key={p.id}
                      onClick={() => addToCart(p.id)}
                      disabled={out || !!pending || busy}
                      className={`relative min-w-0 text-left border rounded-xl p-3 sm:p-4 transition-all duration-150 group ${
                        out
                          ? 'opacity-45 cursor-not-allowed border-border bg-ink-50'
                          : 'border-border bg-white hover:border-brand-400 hover:shadow-lift hover:-translate-y-0.5 active:scale-[0.98]'
                      }`}
                    >
                      <span className={`absolute top-3 right-3 text-[10px] font-bold px-1.5 py-0.5 rounded-md ${out ? 'bg-red-100 text-red-700' : low ? 'bg-amber-100 text-amber-700' : 'bg-ink-100 text-ink-500'}`}>
                        {out ? 'OUT' : `${Number(p.stock_quantity)}`}
                      </span>
                      <p className="font-semibold text-ink-900 text-[13.5px] leading-snug line-clamp-2 min-h-10 pr-8">{p.name}</p>
                      <p className="text-brand-700 font-bold text-[15px] mt-2">{formatKES(p.selling_price)}</p>
                      <p className="text-[11px] text-ink-500 mt-0.5 break-words">{p.sku} · {p.unit}</p>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </Card>

        {/* Cart */}
        <div ref={cartRef} id="current-sale" tabIndex={-1} className="min-w-0 scroll-mt-24 lg:sticky lg:top-[92px]">
        <Card className="flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-border bg-ink-50/40">
            <div className="flex items-center gap-2 mb-3">
              <ShoppingCart size={17} className="text-brand-600" />
              <h3 className="font-bold text-ink-900 text-[15px]">Current sale</h3>
              {cartCount > 0 && <span className="ml-auto text-xs font-bold bg-brand-600 text-white rounded-full px-2 py-0.5">{cartCount} item{cartCount === 1 ? '' : 's'}</span>}
            </div>
            <div className="flex gap-2">
              <Select aria-label="Select customer" value={customerId === '' ? '' : String(customerId)} onChange={(e) => setCustomerId(e.target.value ? Number(e.target.value) : '')} className="bg-white">
                <option value="">Walk-in customer</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}{Number(c.outstanding_balance) > 0 ? ` (owes ${formatKES(c.outstanding_balance)})` : ''}</option>)}
              </Select>
              <Button variant="secondary" onClick={() => setShowCustomerModal(true)} aria-label="New customer" title="New customer" className="px-3"><UserPlus size={17} /></Button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-2" style={{ maxHeight: '300px' }}>
            {cart.length === 0 ? (
              <div className="text-center py-10">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-ink-100 text-ink-400 flex items-center justify-center mb-3"><ShoppingCart size={22} /></div>
                <p className="text-sm text-ink-500">Cart is empty.<br />Tap a product to add it.</p>
              </div>
            ) : cart.map((i) => (
              <div key={i.product_id} className="flex flex-wrap items-center gap-2 border border-border rounded-xl p-2.5 bg-white">
                <div className="flex-1 min-w-[100px]">
                  <p className="text-[13px] font-semibold text-ink-900 truncate">{i.name}</p>
                  <p className="text-xs text-ink-400">{formatKES(i.unit_price)} each</p>
                </div>
                <div className="flex items-center gap-0.5 bg-ink-50 border border-border rounded-lg p-0.5">
                  <button onClick={() => setCart((c) => c.map((x) => x.product_id === i.product_id ? { ...x, quantity: Math.max(1, x.quantity - 1) } : x))} className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-md hover:bg-white text-ink-600 transition" aria-label={`Decrease quantity of ${i.name}`}><Minus size={13} /></button>
                  <span className="w-7 text-center text-[13px] font-bold text-ink-900">{i.quantity}</span>
                  <button onClick={() => addToCart(i.product_id)} className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-md hover:bg-white text-ink-600 transition" aria-label={`Increase quantity of ${i.name}`}><Plus size={13} /></button>
                </div>
                <p className="w-[74px] text-right text-[13px] font-bold text-ink-900">{formatKES(i.quantity * i.unit_price)}</p>
                <button onClick={() => setCart((c) => c.filter((x) => x.product_id !== i.product_id))} className="min-h-10 min-w-10 inline-flex items-center justify-center text-red-600 hover:bg-red-50 rounded-lg transition" aria-label={`Remove ${i.name}`}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>

          <div className="p-5 border-t border-border space-y-3.5 bg-white">
            <div className="flex items-center gap-3">
              <label htmlFor="sale-discount" className="text-[13px] font-medium text-ink-500 w-28 shrink-0">Discount (KES)</label>
              <Input id="sale-discount" type="number" min="0" value={discountTotal || ''} onChange={(e) => setDiscountTotal(Number(e.target.value) || 0)} placeholder="0" className="h-9" />
            </div>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between"><span className="text-ink-500">Subtotal</span><span className="font-medium">{formatKES(subtotal)}</span></div>
              <div className="flex justify-between"><span className="text-ink-500">Tax</span><span className="font-medium">{formatKES(taxTotal)}</span></div>
              <div className="flex justify-between items-baseline pt-2 border-t border-dashed border-border">
                <span className="font-bold text-ink-900">Total</span>
                <span className="text-[22px] font-bold tracking-tight text-brand-700">{formatKES(total)}</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5 bg-ink-100 rounded-xl p-1.5">
              {([['cash', Banknote, 'Cash'], ['mpesa', Smartphone, 'M-Pesa'], ['credit', HandCoins, 'Credit']] as const).map(([m, Icon, label]) => (
                <button
                  key={m}
                  onClick={() => setPayMethod(m)}
                  disabled={!online && m !== 'cash'}
                  aria-pressed={payMethod === m}
                  className={`flex items-center justify-center gap-1.5 min-h-11 py-2 rounded-lg text-[13px] font-semibold transition-all ${payMethod === m ? 'bg-white text-brand-700 shadow-sm' : 'text-ink-500 hover:text-ink-700'}`}
                >
                  <Icon size={16} /> {label}
                </button>
              ))}
            </div>

            {payMethod === 'cash' && (
              <div className="space-y-2">
                <Input aria-label="Amount received in KES" type="number" min="0" value={amountReceived} onChange={(e) => setAmountReceived(e.target.value)} placeholder="Amount received (KES)" className="h-11 text-base" />
                {received > 0 && <p className="text-sm text-right">Change: <strong className={change < 0 ? 'text-red-600' : 'text-brand-700'}>{formatKES(Math.max(0, change))}</strong></p>}
              </div>
            )}
            {payMethod === 'mpesa' && (
              <div className="space-y-1"><p className="text-xs text-amber-700">Manual reference only. Confirm receipt of funds independently; no live M-Pesa verification.</p><Input aria-label="M-Pesa transaction reference" value={mpesaRef} onChange={(e) => setMpesaRef(e.target.value)} placeholder="M-Pesa transaction code (e.g. QK7X2P9M4N)" className="h-11" /></div>
            )}
            {payMethod === 'credit' && (
              <p className="text-xs text-ink-500 leading-relaxed bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">The full amount will be added to the customer's outstanding balance.</p>
            )}

            <Button className="w-full h-12 text-[15px]" disabled={busy || !!pending || !canQueue || !outboxReady || cart.length === 0} onClick={checkout}>
              {busy ? 'Processing…' : `Complete sale · ${formatKES(total)}`}
            </Button>
          </div>
        </Card>
        </div>
      </div>
      {cartCount > 0 && <div className="fixed bottom-0 inset-x-0 z-20 lg:hidden bg-white border-t border-border px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-pop">
        <button type="button" onClick={() => { cartRef.current?.scrollIntoView({ block: 'start' }); cartRef.current?.focus({ preventScroll: true }) }} className="w-[calc(100%-4rem)] min-h-12 flex items-center justify-between gap-2 rounded-xl bg-brand-600 text-white font-semibold px-4">
          <span><ShoppingCart size={17} className="inline mr-1.5" /> View cart ({cartCount})</span><span className="tabular-nums whitespace-nowrap">{formatKES(total)}</span>
        </button>
      </div>}

      {/* New customer modal */}
      <Modal open={showCustomerModal} onClose={() => setShowCustomerModal(false)} title="New customer">
        <div className="space-y-4">
          <Input value={newCust.name} onChange={(e) => setNewCust({ ...newCust, name: e.target.value })} placeholder="Customer name" />
          <Input value={newCust.phone} onChange={(e) => setNewCust({ ...newCust, phone: e.target.value })} placeholder="Phone number" />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setShowCustomerModal(false)}>Cancel</Button>
            <Button onClick={quickAddCustomer}>Add customer</Button>
          </div>
        </div>
      </Modal>

      {/* Barcode scan modal */}
      <Modal open={scanOpen} onClose={() => setScanOpen(false)} title="Scan barcode">
        <video ref={videoRef} className="w-full rounded-xl bg-ink-950 aspect-video" playsInline muted />
        <p className="text-sm text-ink-500 mt-3 text-center">Point your camera at a barcode, or type it below:</p>
        <div className="flex gap-2 mt-2">
          <Input id="manual-barcode" placeholder="Type barcode / SKU" onKeyDown={(e) => { if (e.key === 'Enter') scanBarcode((e.target as HTMLInputElement).value) }} />
          <Button onClick={() => { const el = document.getElementById('manual-barcode') as HTMLInputElement; if (el?.value) scanBarcode(el.value) }}>Add</Button>
        </div>
      </Modal>

      {/* Receipt modal */}
      <Modal open={!!receipt} onClose={() => setReceipt(null)} title="Sale complete">
        {receipt && (
          <div>
            <div className="flex items-center gap-2 text-brand-700 mb-4 font-medium"><CheckCircle2 size={20} /> Sale recorded successfully.</div>
            <div id="receipt-print" className="border border-border rounded-xl p-5 text-sm space-y-1 bg-ink-50/50">
              <p className="font-bold text-center text-base">{business?.name}</p>
              <p className="text-center text-ink-500">{business?.location ?? ''} · {business?.phone ?? ''}</p>
              <p className="text-center text-ink-500">Receipt: {String(receipt.sale.receipt_number)}</p>
              <hr className="border-border my-2" />
              {(receipt.items as Record<string, unknown>[]).map((it, i) => (
                <div key={i} className="flex justify-between">
                  <span>{String(it.product_name)} × {String(it.quantity)}</span>
                  <span>{formatKES(Number(it.line_total))}</span>
                </div>
              ))}
              <hr className="border-border my-2" />
              <div className="flex justify-between"><span>Subtotal</span><span>{formatKES(Number(receipt.sale.subtotal))}</span></div>
              <div className="flex justify-between"><span>Discount</span><span>-{formatKES(Number(receipt.sale.discount_amount))}</span></div>
              <div className="flex justify-between"><span>Tax</span><span>{formatKES(Number(receipt.sale.tax_amount))}</span></div>
              <div className="flex justify-between font-bold"><span>Total</span><span>{formatKES(Number(receipt.sale.total))}</span></div>
              <div className="flex justify-between"><span>Paid</span><span>{formatKES(Number(receipt.sale.amount_paid))}</span></div>
              <p className="text-center text-ink-500 mt-2">{business?.receipt_footer ?? 'Thank you for shopping with us!'}</p>
            </div>
            <div className="flex justify-end gap-2 mt-4">
              <Button variant="secondary" onClick={() => window.print()}><Printer size={16} /> Print</Button>
              <Button onClick={() => setReceipt(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
