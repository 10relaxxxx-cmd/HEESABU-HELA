import { useState, type FormEvent } from 'react'
import { Headset, Send } from 'lucide-react'
import { Button, Card, Field, Input, PageHeader, Textarea } from '@/components/ui'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'

interface TicketResponse {
  ticketId: string
}

export function SupportPage() {
  const profile = useAppStore((state) => state.profile)
  const business = useAppStore((state) => state.business)
  const toast = useToast()
  const [form, setForm] = useState({
    name: profile?.full_name ?? '',
    email: profile?.email ?? '',
    subject: '',
    message: '',
  })
  const [sending, setSending] = useState(false)
  const [ticketId, setTicketId] = useState<string | null>(null)

  async function submitTicket(event: FormEvent) {
    event.preventDefault()
    setSending(true)
    setTicketId(null)
    try {
      const result = await api.post<TicketResponse>('/support/tickets', form)
      setTicketId(result.ticketId)
      setForm((current) => ({ ...current, subject: '', message: '' }))
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not send your support request.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div>
      <PageHeader
        title="24/7 Support"
        subtitle="Open a support ticket any time. Our team will reply to your email."
      />
      <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(260px,1fr)] gap-6 items-start">
        <Card>
          <form onSubmit={submitTicket} className="p-5 sm:p-6 space-y-4">
            {ticketId && (
              <div
                role="status"
                className="rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800"
              >
                Ticket sent successfully. Your reference is <strong>{ticketId}</strong>.
              </div>
            )}
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Your name">
                <Input
                  required
                  maxLength={120}
                  autoComplete="name"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </Field>
              <Field label="Reply-to email">
                <Input
                  required
                  type="email"
                  maxLength={254}
                  autoComplete="email"
                  value={form.email}
                  onChange={(event) => setForm({ ...form, email: event.target.value })}
                />
              </Field>
            </div>
            <Field label="Subject">
              <Input
                required
                maxLength={120}
                value={form.subject}
                onChange={(event) => setForm({ ...form, subject: event.target.value })}
                placeholder="What do you need help with?"
              />
            </Field>
            <Field label="How can we help?">
              <Textarea
                required
                minLength={10}
                maxLength={5000}
                rows={7}
                value={form.message}
                onChange={(event) => setForm({ ...form, message: event.target.value })}
                placeholder="Describe the issue or question. Include any steps that will help us understand it."
              />
            </Field>
            <Button disabled={sending}>
              <Send size={16} /> {sending ? 'Sending ticket…' : 'Send support ticket'}
            </Button>
          </form>
        </Card>

        <Card className="p-5 sm:p-6">
          <div className="w-11 h-11 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center">
            <Headset size={22} />
          </div>
          <h2 className="font-semibold text-ink-900 mt-4">We’re here to help</h2>
          <p className="text-sm text-ink-500 mt-2 leading-relaxed">
            Send a ticket any time and we’ll follow up at the email address you provide.
          </p>
          {business?.name && (
            <p className="text-xs text-ink-400 mt-4">Business: {business.name}</p>
          )}
        </Card>
      </div>
    </div>
  )
}
