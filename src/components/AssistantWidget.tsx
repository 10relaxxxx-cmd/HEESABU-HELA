import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, Check, LoaderCircle, Mic, ImagePlus, Send, Sparkles, Trash2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { useAssistantVoice } from '@/hooks/useAssistantVoice'

type ProposedAction = {
  id: string
  type: 'create_product' | 'stock_change' | 'price_change'
  name?: string | null
  sku?: string | null
  barcode?: string | null
  categoryName?: string | null
  costPrice?: number | string | null
  sellingPrice?: number | string | null
  openingQuantity?: number | string | null
  unit?: string | null
  branchName?: string | null
  productName?: string | null
  direction?: 'add' | 'remove' | 'set'
  quantity?: number | string | null
  newSellingPrice?: number | string | null
  newCostPrice?: number | string | null
  errors: string[]
  warnings: string[]
  preview?: {
    productName: string
    sku: string
    branchName: string | null
    previousQuantity?: number
    newQuantity?: number
    previousSellingPrice?: number
    newSellingPrice?: number
    previousCostPrice?: number
    newCostPrice?: number
    unit?: string
  }
}

type AssistantMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  rows?: Record<string, unknown>[]
  summary?: Record<string, unknown>
}

type AssistantResponse = {
  kind: 'clarification' | 'query' | 'proposal' | 'result' | 'cancelled'
  operationId?: string
  reply: string
  actions?: ProposedAction[]
  rows?: Record<string, unknown>[]
  summary?: Record<string, unknown>
  results?: Array<Record<string, unknown>>
}

const SUGGESTIONS = [
  'I bought 50 packets of unga at 120 bob each. Sell them at 150.',
  'Ongeza bidhaa mpya sukari, kilo 20, nunua 140, uza 170 kwa kilo.',
  'Show products running low on stock',
  'Onyesha bidhaa zenye stock kidogo',
  'Search products by name, SKU or barcode',
  'Show recent stock movements',
]

function message(role: AssistantMessage['role'], content: string, extra: Partial<AssistantMessage> = {}): AssistantMessage {
  return { id: crypto.randomUUID(), role, content, ...extra }
}

function rowValue(row: Record<string, unknown>, key: string) {
  const value = row[key]
  if (value === null || value === undefined || value === '') return '—'
  return String(value)
}

function formatCurrency(value: unknown) {
  const amount = Number(value)
  return Number.isFinite(amount) ? `KES ${amount.toLocaleString('en-KE', { maximumFractionDigits: 2 })}` : '—'
}

function editableProductAction(action: ProposedAction) {
  return {
    id: action.id,
    type: action.type,
    name: action.name ?? null,
    sku: action.sku ?? null,
    barcode: action.barcode ?? null,
    categoryName: action.categoryName ?? null,
    costPrice: action.costPrice ?? null,
    sellingPrice: action.sellingPrice ?? null,
    openingQuantity: action.openingQuantity ?? null,
    unit: action.unit ?? null,
    branchName: action.branchName ?? null,
  }
}

export function AssistantWidget({ onCatalogChange, branchId = null, role = 'owner', checkoutLayout = false }: { checkoutLayout?: boolean; onCatalogChange?: () => void; branchId?: number | null; role?: string } = {}) {
  const [open, setOpen] = useState(false)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [operationId, setOperationId] = useState<string | null>(null)
  const finance = ['owner', 'admin', 'manager', 'accountant'].includes(role)
  const catalogue = ['owner', 'admin', 'manager', 'inventory_manager'].includes(role)
  const [scanning, setScanning] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [actions, setActions] = useState<ProposedAction[]>([])
  const [messages, setMessages] = useState<AssistantMessage[]>([
    message('assistant', catalogue ? 'Hi! Ask about your shop in ordinary English or Kiswahili. Confirm any product changes before saving.' : 'Hi! Ask for sales, profit, expenses or a sales forecast.'),
  ])
  const panelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const voice = useAssistantVoice(text => setInput(previous => `${previous} ${text}`.trim().slice(0,4000)), open && !busy && !scanning && !operationId)
  const suggestions = [...(catalogue ? [...SUGGESTIONS, 'Restock suggestions'] : []), ...(finance ? ['Sales today', 'Faida mwezi huu', 'Expenses last 7 days', 'Top products last 30 days', 'Sales forecast'] : [])]

  async function scan(file: File | undefined) {
    if (!file || scanning || busy || voice.listening || operationId) return
    if (!['image/jpeg','image/png'].includes(file.type) || file.size > 2 * 1024 * 1024) { setErrorText('Choose a JPEG or PNG receipt up to 2 MB.'); return }
    setScanning(true); setErrorText(null)
    try {
      const image = await new Promise<string>((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = reject; reader.readAsDataURL(file) })
      const output = await api.post<{text:string;truncated:boolean}>('/assistant/scan',{image,mime:file.type})
      setInput(output.text.slice(0,3500))
      setErrorText(output.truncated ? 'Scan truncated. Review and redact private details before sending to the configured AI provider.' : 'Review and redact private details before sending to the configured AI provider. Describe what to do; nothing has been saved.')
    } catch (cause) { setErrorText(cause instanceof Error ? cause.message : 'Receipt scanning failed.') } finally { setScanning(false); if(fileRef.current)fileRef.current.value='' }
  }

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      launcherRef.current?.focus()
    }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [open])

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, busy, open, actions])

  function appendAssistant(content: string, extra: Partial<AssistantMessage> = {}) {
    setMessages((items) => [...items, message('assistant', content, extra)])
  }

  async function send(text: string) {
    const request = text.trim()
    if (!request || busy || scanning || voice.listening || operationId) return
    setInput('')
    setErrorText(null)
    const history = messages.filter(item => item.role === 'user').slice(-8).map(({ role, content }) => ({ role, content }))
    setMessages((items) => [...items, message('user', request)])
    setBusy(true)
    try {
      const response = await api.post<AssistantResponse>('/assistant/propose', {
        message: request,
        history,
        requestId: crypto.randomUUID(),
        branchId,
      })
      if (response.kind === 'proposal' && response.operationId) {
        setOperationId(response.operationId)
        setActions(response.actions ?? [])
      }
      appendAssistant(response.reply, { rows: response.rows, summary: response.summary })
    } catch (cause) {
      appendAssistant(cause instanceof Error ? cause.message : 'The assistant request failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  function editAction(id: string, field: keyof ProposedAction, value: string | null) {
    setActions((current) => current.map((action) =>
      action.id === id ? { ...action, [field]: value } : action
    ))
  }

  function removeAction(id: string) {
    setActions((current) => current.filter((action) => action.id !== id))
  }

  async function confirm() {
    if (!operationId || !actions.length || busy) return
    setBusy(true)
    setErrorText(null)
    try {
      const response = await api.post<AssistantResponse>('/assistant/confirm', {
        operationId,
        confirmed: true,
        actions: actions.map((action) => action.type === 'create_product'
          ? editableProductAction(action)
          : { id: action.id }),
      })
      setOperationId(null)
      setActions([])
      const results = response.results ?? []
      const failed = results.filter((result) => result.status === 'failed')
      const success = results.some((result) => result.status === 'created' || result.status === 'succeeded')
      appendAssistant(response.reply, {
        rows: results.map((result) => ({
          Item: result.name ?? result.productName ?? result.id,
          Result: result.status,
          Details: result.reason ?? result.sku ?? result.newQuantity ?? '',
        })),
      })
      if (success) {
        onCatalogChange?.()
        window.dispatchEvent(new CustomEvent('hh-assistant-catalog-change'))
      }
      if (failed.length) setErrorText(`${failed.length} row${failed.length === 1 ? '' : 's'} failed. See the results above.`)
    } catch (cause) {
      setErrorText(cause instanceof Error ? cause.message : 'Could not confirm these changes. Review and try again.')
    } finally {
      setBusy(false)
    }
  }

  async function cancelProposal() {
    if (!operationId || busy) return
    setBusy(true)
    setErrorText(null)
    try {
      await api.post('/assistant/cancel', { operationId })
      setOperationId(null)
      setActions([])
      appendAssistant('Cancelled. No changes were saved.')
    } catch (cause) {
      setErrorText(cause instanceof Error ? cause.message : 'Could not cancel this review.')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void send(input)
  }

  return (
    <>
      {open && (
        <section
          ref={panelRef}
          role="dialog"
          aria-label="HESABU HELA AI Product Assistant"
          className="fixed inset-x-2 bottom-2 z-50 flex h-[min(760px,calc(100dvh-1rem))] flex-col overflow-hidden rounded-2xl border border-border bg-white shadow-pop sm:inset-x-auto sm:bottom-6 sm:right-6 sm:h-[min(720px,calc(100dvh-3rem))] sm:w-[min(540px,calc(100vw-3rem))]"
        >
          <header className="flex items-center gap-3 bg-forest px-4 py-3 text-white">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-500">
              <Sparkles size={18} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold leading-tight">HESABU HELA Assistant</p>
              <p className="text-xs text-white/70">{catalogue ? 'Products · Stock · Prices' : 'Read-only business reports'}</p>
              <p className="text-xs text-white/70">{branchId ? 'Insights use the selected branch; product edits require branch review.' : 'Insights cover all branches.'}</p>
            </div>
            <button
              type="button"
              onClick={() => { setOpen(false); launcherRef.current?.focus() }}
              aria-label="Close assistant"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10"
            >
              <X size={18} />
            </button>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto bg-ink-50/60 px-3 py-4 sm:px-4" aria-live="polite">
            {messages.map((item) => (
              <div key={item.id} className={item.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
                <div className={item.role === 'user'
                  ? 'max-w-[88%] rounded-2xl rounded-br-md bg-brand-600 px-3.5 py-2.5 text-sm leading-relaxed text-white'
                  : 'max-w-[96%] rounded-2xl rounded-bl-md border border-border bg-white px-3.5 py-2.5 text-sm leading-relaxed text-ink-700'}
                >
                  <p className="whitespace-pre-line">{item.content}</p>
                  {item.summary && (
                    <dl className="mt-3 grid grid-cols-2 gap-2 text-xs">
                      <div><dt className="text-ink-500">Products</dt><dd className="font-semibold">{rowValue(item.summary, 'product_count')}</dd></div>
                      <div><dt className="text-ink-500">Low stock</dt><dd className="font-semibold">{rowValue(item.summary, 'low_stock_count')}</dd></div>
                      <div><dt className="text-ink-500">Out of stock</dt><dd className="font-semibold">{rowValue(item.summary, 'out_of_stock_count')}</dd></div>
                      <div><dt className="text-ink-500">Stock cost value</dt><dd className="font-semibold">{formatCurrency(item.summary.cost_value)}</dd></div>
                    </dl>
                  )}
                  {item.rows && item.rows.length > 0 && (
                    <div className="mt-3 max-h-56 overflow-auto rounded-lg border border-border">
                      <table className="w-full min-w-max text-left text-xs">
                        <thead className="sticky top-0 bg-surface text-ink-500">
                          <tr>
                            {Object.keys(item.rows[0]).map((key) => <th key={key} className="px-2.5 py-2 font-semibold">{key}</th>)}
                          </tr>
                        </thead>
                        <tbody>
                          {item.rows.map((row, index) => (
                            <tr key={index} className="border-t border-border">
                              {Object.keys(item.rows?.[0] ?? {}).map((key) => (
                                <td key={key} className="px-2.5 py-2">{rowValue(row, key)}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {actions.length > 0 && operationId && (
              <section className="rounded-xl border border-brand-200 bg-white p-3 shadow-sm sm:p-4" aria-label="Review proposed changes">
                <div className="mb-3">
                  <h3 className="font-semibold text-ink-900">Review before saving</h3>
                  <p className="text-xs text-ink-500">Edit product rows, remove any row, or cancel. Nothing is saved until you confirm.</p>
                </div>
                <div className="max-h-80 overflow-auto pr-1">
                  <table className="w-full min-w-[420px] border-separate border-spacing-0 text-left text-xs">
                    <thead className="sticky top-0 z-10 bg-surface text-ink-500">
                      <tr>
                        <th scope="col" className="px-2 py-2 font-semibold">Change</th>
                        <th scope="col" className="px-2 py-2 font-semibold">Review details</th>
                        <th scope="col" className="px-2 py-2 font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {actions.map((action) => (
                        <tr key={action.id} className="align-top">
                          <td className="border-t border-border px-2 py-3">
                            <p className="font-semibold uppercase tracking-wide text-brand-700">
                              {action.type === 'create_product' ? 'New product'
                                : action.type === 'stock_change' ? 'Stock change' : 'Price change'}
                            </p>
                            {action.productName && <p className="mt-1 text-ink-600">{action.productName}</p>}
                          </td>
                          <td className="min-w-[260px] border-t border-border px-2 py-3">
                            {action.type === 'create_product' ? (
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <ReviewInput label="Product name" value={action.name} onChange={(value) => editAction(action.id, 'name', value)} />
                                <ReviewInput label="SKU" value={action.sku} onChange={(value) => editAction(action.id, 'sku', value)} />
                                <ReviewInput label="Barcode" value={action.barcode} onChange={(value) => editAction(action.id, 'barcode', value)} />
                                <ReviewInput label="Category (existing)" value={action.categoryName} onChange={(value) => editAction(action.id, 'categoryName', value)} />
                                <ReviewInput label="Cost price (KES)" numeric value={action.costPrice} onChange={(value) => editAction(action.id, 'costPrice', value)} />
                                <ReviewInput label="Selling price (KES)" numeric value={action.sellingPrice} onChange={(value) => editAction(action.id, 'sellingPrice', value)} />
                                <ReviewInput label="Opening quantity (optional)" numeric value={action.openingQuantity} onChange={(value) => editAction(action.id, 'openingQuantity', value)} />
                                <ReviewInput label="Unit" value={action.unit} onChange={(value) => editAction(action.id, 'unit', value)} />
                                {action.openingQuantity !== null && action.openingQuantity !== undefined && (
                                  <ReviewInput label="Branch (if applicable)" value={action.branchName} onChange={(value) => editAction(action.id, 'branchName', value)} />
                                )}
                              </div>
                            ) : (
                              <div className="space-y-1 text-sm text-ink-700">
                                {action.type === 'stock_change' ? (
                                  <>
                                    <p><strong>{action.productName}</strong> · {action.direction} {action.quantity} {action.preview?.unit ?? ''}</p>
                                    <p className="text-xs text-ink-500">
                                      {action.preview?.branchName ?? 'Business-wide'}: {action.preview?.previousQuantity} → {action.preview?.newQuantity}
                                    </p>
                                  </>
                                ) : (
                                  <>
                                    <p><strong>{action.productName}</strong> · {action.sku}</p>
                                    <p className="text-xs text-ink-500">Price changes apply across all branches.</p>
                                    <p className="text-xs text-ink-500">Selling: {formatCurrency(action.preview?.previousSellingPrice)} → {formatCurrency(action.preview?.newSellingPrice)}</p>
                                    <p className="text-xs text-ink-500">Cost: {formatCurrency(action.preview?.previousCostPrice)} → {formatCurrency(action.preview?.newCostPrice)}</p>
                                  </>
                                )}
                              </div>
                            )}

                            {action.errors.length > 0 && (
                              <ul className="mt-2 space-y-1 text-xs text-red-700">
                                {action.errors.map((item) => <li key={item} className="flex gap-1"><AlertCircle size={13} className="mt-0.5 shrink-0" />{item}</li>)}
                              </ul>
                            )}
                            {action.warnings.map((item) => <p key={item} className="mt-2 text-xs text-amber-700">{item}</p>)}
                          </td>
                          <td className="border-t border-border px-2 py-3">
                            <button
                              type="button"
                              aria-label={`Remove ${action.name ?? action.productName ?? 'action'}`}
                              onClick={() => removeAction(action.id)}
                              className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-500 hover:bg-red-50 hover:text-red-600"
                            >
                              <Trash2 size={16} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void cancelProposal()}
                    className="min-h-10 rounded-lg border border-border px-3 py-2 text-sm font-medium text-ink-700 hover:bg-surface disabled:opacity-50"
                  >
                    Cancel all
                  </button>
                  <button
                    type="button"
                    disabled={busy || actions.length === 0}
                    onClick={() => void confirm()}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}
                    Confirm and save {actions.length}
                  </button>
                </div>
              </section>
            )}

            {busy && (
              <div className="flex items-center gap-2 text-sm text-ink-500" role="status">
                <LoaderCircle size={16} className="animate-spin" /> Working on your request…
              </div>
            )}
            <div ref={endRef} />
          </div>

          {messages.length <= 1 && !busy && (
            <div className="flex flex-wrap gap-2 bg-ink-50/60 px-3 pb-3 sm:px-4">
              {suggestions.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={Boolean(operationId) || scanning || voice.listening}
                  onClick={() => void send(suggestion)}
                  className="min-h-9 rounded-full border border-border bg-white px-3 py-1.5 text-xs font-medium text-ink-700 hover:border-brand-300 hover:text-brand-700 disabled:opacity-50"
                >
                  {suggestion}
                </button>
              ))}
            </div>
          )}

          {voice.error && <p className="px-4 text-xs text-red-700" role="alert">{voice.error}</p>}
          {errorText && <p className="border-t border-red-100 bg-red-50 px-4 py-2 text-xs text-red-700" role="alert">{errorText}</p>}

          {(voice.available || catalogue) && <div className="flex flex-wrap gap-2 items-center px-3 py-2 border-t border-border text-xs">
            {voice.available && <>
              <select aria-label="Voice language" value={voice.language} disabled={voice.listening} onChange={event=>voice.setLanguage(event.target.value)}><option value="en-KE">English (Kenya)</option><option value="sw-KE">Kiswahili</option></select>
              <button type="button" disabled={busy || scanning || Boolean(operationId)} onClick={voice.toggle} className="flex gap-1 items-center" aria-label={voice.listening?'Stop voice input':'Start voice input'}><Mic size={16}/> {voice.listening?'Stop':'Dictate'}</button>
              <span className="text-ink-500">Voice may use your browser’s speech service; review before sending.</span>
            </>}
            {catalogue && <>
              <input ref={fileRef} type="file" accept="image/png,image/jpeg" hidden onChange={event=>void scan(event.target.files?.[0])}/>
              <button type="button" disabled={busy || scanning || voice.listening || Boolean(operationId)} onClick={()=>fileRef.current?.click()} className="flex gap-1 items-center"><ImagePlus size={16}/> {scanning?'Scanning…':'Scan receipt'}</button>
            </>}
          </div>}
          <form onSubmit={submit} className="flex items-center gap-2 border-t border-border bg-white p-3">
            <textarea
              rows={2}
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              disabled={busy || scanning || voice.listening || Boolean(operationId)}
              maxLength={4000}
              aria-label="Message the assistant"
              placeholder={operationId ? 'Review or cancel the pending changes above' : 'Ask about your business…'}
              className="min-h-11 min-w-0 flex-1 rounded-full border border-border bg-ink-50/60 px-4 text-sm outline-none transition focus:border-brand-400 focus:bg-white disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={busy || scanning || voice.listening || Boolean(operationId) || !input.trim()}
              aria-label="Send message"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand-600 text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send size={17} />
            </button>
          </form>
        </section>
      )}

      <button
        ref={launcherRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={open ? 'Close assistant' : 'Open AI Product Assistant'}
        aria-expanded={open}
        className={`fixed right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-pop transition hover:bg-brand-700 sm:right-6 ${checkoutLayout ? "bottom-3 lg:bottom-6" : "bottom-4 sm:bottom-6"}`}
      >
        {open ? <X size={21} /> : <Sparkles size={22} />}
      </button>
    </>
  )
}

function ReviewInput({
  label,
  value,
  numeric = false,
  onChange,
}: {
  label: string
  value: number | string | null | undefined
  numeric?: boolean
  onChange: (value: string | null) => void
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] font-medium text-ink-500">{label}</span>
      <input
        type={numeric ? 'number' : 'text'}
        inputMode={numeric ? 'decimal' : undefined}
        min={numeric ? '0' : undefined}
        step={numeric ? 'any' : undefined}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
        className="min-h-10 w-full rounded-lg border border-border px-2.5 text-sm outline-none focus:border-brand-400"
      />
    </label>
  )
}
