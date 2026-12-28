import { useState } from 'react'
import type { FormEvent } from 'react'
import { Bot, Send } from 'lucide-react'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'
import { PageHeader } from '@/components/ui'

type Reply = { answer: string; mode: 'built-in' | 'local-model'; scope: string }
type Exchange = { question: string; reply?: Reply; error?: string }
const financeRoles = ['owner', 'admin', 'manager', 'accountant']
const inventoryRoles = ['owner', 'admin', 'manager', 'inventory_manager']

export function AssistantPage() {
  const { business, membership, profile, activeBranchId, branches } = useAppStore()
  const role = membership?.role ?? ''
  const canFinance = financeRoles.includes(role)
  const canStock = inventoryRoles.includes(role)
  if (!business || !profile || !membership || (!canFinance && !canStock)) {
    return <div className="p-5 text-ink-600">This assistant requires an authorized business role.</div>
  }
  const branch = branches.find(b => String(b.id) === String(activeBranchId))
  return <AssistantChat key={`${business.id}:${profile.id}:${role}:${activeBranchId ?? ''}`} canFinance={canFinance} canStock={canStock} branchId={activeBranchId == null ? null : Number(activeBranchId)} scope={branch?.name ?? 'All branches'} />
}

function AssistantChat({ canFinance, canStock, branchId, scope }: { canFinance: boolean; canStock: boolean; branchId: number | null; scope: string }) {
  const [question, setQuestion] = useState('')
  const [messages, setMessages] = useState<Exchange[]>([])
  const [pending, setPending] = useState(false)
  const suggestions = [...(canFinance ? ['Sales today', 'Profit this month', 'Expenses last 7 days', 'Top products last 30 days'] : []), ...(canStock ? ['Low stock'] : [])]
  async function send(input: string) {
    const message = input.trim()
    if (!message || pending || message.length > 500) return
    setPending(true)
    setQuestion('')
    try {
      const reply = await api.post<Reply>('/ai/chat', { message, branchId })
      setMessages(prev => [...prev, { question: message, reply }].slice(-20))
    } catch (err) {
      setMessages(prev => [...prev, { question: message, error: err instanceof Error ? err.message : 'Unable to load an answer.' }].slice(-20))
    } finally { setPending(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void send(question) }
  return <div className="max-w-4xl mx-auto">
    <PageHeader title="Business Assistant" subtitle="Ask about your recorded business activity." />
    <section className="bg-white border border-ink-200 rounded-2xl shadow-card overflow-hidden">
      <div className="flex items-center gap-3 bg-forest text-white px-5 py-4">
        <div className="bg-white/15 rounded-xl p-2.5"><Bot size={24} /></div>
        <div><h2 className="font-semibold">HESABU HELA Assistant</h2><p className="text-sm text-white/80">Current scope: {scope}</p></div>
      </div>
      <div className="p-4 sm:p-6 space-y-5">
        <p className="text-ink-600 text-sm">Choose a question or type your own. Answers use current records and cannot change your data. Each question is independent.</p>
        <div className="flex flex-wrap gap-2">{suggestions.map(s => <button key={s} type="button" disabled={pending} onClick={() => void send(s)} className="rounded-full border border-ink-200 px-3 py-2 text-sm text-ink-700 hover:bg-brand-50 disabled:opacity-50">{s}</button>)}</div>
        <div className="space-y-4 max-h-[55vh] overflow-y-auto" role="log" aria-live="polite">
          {messages.map((m, i) => <div key={i} className="space-y-2">
            <div className="flex justify-end"><p className="max-w-[85%] rounded-2xl bg-brand-100 px-4 py-3 text-sm break-words">{m.question}</p></div>
            <div className="rounded-2xl bg-ink-100 px-4 py-3 text-sm text-ink-900 whitespace-pre-wrap break-words">{m.reply?.answer ?? m.error}</div>
            {m.reply && <p className="text-xs text-ink-500">{m.reply.mode === 'local-model' ? 'Local model interpreted the question' : 'Built-in answers'} · Calculated by the server</p>}
          </div>)}
          {pending && <p className="text-sm text-ink-500">Checking your records…</p>}
        </div>
        <form onSubmit={submit} className="flex items-end gap-2 border-t border-ink-200 pt-4">
          <div className="flex-1 min-w-0"><label htmlFor="assistant-question" className="block text-sm font-medium text-ink-700 mb-1">Your question</label><textarea id="assistant-question" rows={2} maxLength={500} value={question} onChange={e => setQuestion(e.target.value)} placeholder="How much did we sell today?" className="w-full rounded-xl border border-ink-300 px-3 py-2 text-sm resize-y focus:outline-none focus:ring-2 focus:ring-brand-500" /></div>
          <button type="submit" disabled={pending || !question.trim()} className="flex items-center gap-2 rounded-xl bg-forest px-4 py-3 text-white text-sm font-semibold disabled:opacity-50"><Send size={16} /> Send</button>
        </form>
      </div>
    </section>
  </div>
}
