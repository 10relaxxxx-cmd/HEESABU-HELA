import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Headset, MessageSquareText, Send } from 'lucide-react'
import { Badge, Button, Card, Field, Input, PageHeader, Select, Textarea } from '@/components/ui'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useAppStore } from '@/store/appStore'

type NotificationStatus = 'pending' | 'sent' | 'failed' | 'not_configured'

interface TicketSummary {
  ticketRef: string
  subject: string
  category: string
  priority: string
  status: string
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

interface TicketEvent {
  actorRole: string
  actorName: string | null
  eventType: 'created' | 'status_changed' | 'response_added'
  previousStatus: string | null
  newStatus: string | null
  message: string | null
  notificationStatus: NotificationStatus | 'not_required'
  createdAt: string
}

interface TicketDetails extends TicketSummary {
  contactName: string
  contactEmail: string
  message: string
}

interface TicketDetailResponse {
  ticket: TicketDetails
  events: TicketEvent[]
}

interface TicketSubmissionResponse {
  ticketRef: string
  notificationStatus: NotificationStatus
  duplicate?: boolean
}

const initialForm = {
  name: '',
  email: '',
  subject: '',
  message: '',
  category: 'general',
}

function notificationMessage(status: NotificationStatus) {
  if (status === 'sent') return 'Our support team has been notified.'
  if (status === 'failed') return 'Your ticket is saved, but its email notification could not be delivered.'
  if (status === 'not_configured') return 'Your ticket is saved, but email notifications are not configured.'
  return 'Your ticket is saved and its notification is pending.'
}

export function SupportPage() {
  const profile = useAppStore((state) => state.profile)
  const business = useAppStore((state) => state.business)
  const toast = useToast()
  const [form, setForm] = useState({
    ...initialForm,
    name: profile?.full_name ?? '',
    email: profile?.email ?? '',
  })
  const [contactFieldsTouched, setContactFieldsTouched] = useState({ name: false, email: false })
  const effectiveForm = {
    ...form,
    name: contactFieldsTouched.name ? form.name : profile?.full_name || form.name,
    email: contactFieldsTouched.email ? form.email : profile?.email || form.email,
  }
  const [sending, setSending] = useState(false)
  const [submission, setSubmission] = useState<TicketSubmissionResponse | null>(null)
  const [tickets, setTickets] = useState<TicketSummary[]>([])
  const [ticketsLoading, setTicketsLoading] = useState(true)
  const [ticketsError, setTicketsError] = useState<string | null>(null)
  const [selectedTicket, setSelectedTicket] = useState<TicketDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const submissionKey = useRef<{ key: string; payload: string } | null>(null)
  const sendingRef = useRef(false)

  const loadTickets = useCallback(async () => {
    setTicketsLoading(true)
    try {
      setTickets(await api.get<TicketSummary[]>('/support/tickets'))
      setTicketsError(null)
    } catch (error) {
      setTicketsError(error instanceof Error ? error.message : 'Could not load ticket history.')
    } finally {
      setTicketsLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    api.get<TicketSummary[]>('/support/tickets')
      .then((result) => {
        if (active) {
          setTickets(result)
          setTicketsError(null)
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setTicketsError(error instanceof Error ? error.message : 'Could not load ticket history.')
        }
      })
      .finally(() => {
        if (active) setTicketsLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function viewTicket(ticketRef: string) {
    setDetailLoading(true)
    try {
      setSelectedTicket(await api.get<TicketDetailResponse>(`/support/tickets/${encodeURIComponent(ticketRef)}`))
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not load this ticket.')
    } finally {
      setDetailLoading(false)
    }
  }

  async function submitTicket(event: FormEvent) {
    event.preventDefault()
    if (sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setSubmission(null)
    try {
      const payload = { ...effectiveForm }
      const payloadKey = JSON.stringify(payload)
      const idempotencyKey = submissionKey.current?.payload === payloadKey
        ? submissionKey.current.key
        : crypto.randomUUID()
      submissionKey.current = { key: idempotencyKey, payload: payloadKey }
      const result = await api.post<TicketSubmissionResponse>('/support/tickets', {
        ...payload,
        idempotencyKey,
      })
      submissionKey.current = null
      setSubmission(result)
      setForm((current) => ({ ...current, subject: '', message: '', category: 'general' }))
      await loadTickets()
      toast('success', `Ticket ${result.ticketRef} was saved.`)
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save your support request.')
    } finally {
      sendingRef.current = false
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
            {submission && (
              <div role="status" className="rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-800">
                Ticket saved. Your reference is <strong>{submission.ticketRef}</strong>.{' '}
                {notificationMessage(submission.notificationStatus)}
              </div>
            )}
            <div className="grid sm:grid-cols-2 gap-4">
              <Field label="Your name">
                <Input
                  required
                  maxLength={120}
                  disabled={sending}
                  autoComplete="name"
                  value={effectiveForm.name}
                  onChange={(event) => {
                    setContactFieldsTouched((current) => ({ ...current, name: true }))
                    setForm({ ...form, name: event.target.value })
                  }}
                />
              </Field>
              <Field label="Reply-to email">
                <Input
                  required
                  type="email"
                  maxLength={254}
                  disabled={sending}
                  autoComplete="email"
                  value={effectiveForm.email}
                  onChange={(event) => {
                    setContactFieldsTouched((current) => ({ ...current, email: true }))
                    setForm({ ...form, email: event.target.value })
                  }}
                />
              </Field>
            </div>
            <Field label="Category">
              <Select disabled={sending} value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                <option value="general">General</option>
                <option value="billing">Billing</option>
                <option value="technical">Technical issue</option>
                <option value="account">Account access</option>
                <option value="other">Other</option>
              </Select>
            </Field>
            <Field label="Subject">
              <Input
                required
                maxLength={120}
                disabled={sending}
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
                disabled={sending}
                value={form.message}
                onChange={(event) => setForm({ ...form, message: event.target.value })}
                placeholder="Describe the issue or question. Include any steps that will help us understand it."
              />
            </Field>
            <Button type="submit" disabled={sending}>
              <Send size={16} /> {sending ? 'Saving ticket…' : 'Send support ticket'}
            </Button>
          </form>
        </Card>

        <Card className="p-5 sm:p-6">
          <div className="w-11 h-11 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center">
            <Headset size={22} />
          </div>
          <h2 className="font-semibold text-ink-900 mt-4">We’re here to help</h2>
          <p className="text-sm text-ink-500 mt-2 leading-relaxed">
            Your request is saved securely, even if email notifications are temporarily unavailable.
          </p>
          {business?.name && (
            <p className="text-xs text-ink-400 mt-4">Business: {business.name}</p>
          )}
        </Card>
      </div>

      <Card className="mt-6">
        <div className="px-5 py-4 border-b border-border">
          <h2 className="font-semibold text-ink-900">Ticket history</h2>
          <p className="mt-1 text-sm text-ink-500">Tickets are visible to active members of this business.</p>
        </div>
        {ticketsLoading ? (
          <p className="p-5 text-sm text-ink-500">Loading ticket history…</p>
        ) : ticketsError ? (
          <p role="alert" className="p-5 text-sm text-red-700">{ticketsError}</p>
        ) : tickets.length === 0 ? (
          <p className="p-5 text-sm text-ink-500">No support tickets yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {tickets.map((ticket) => (
              <li key={ticket.ticketRef} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <p className="font-medium text-ink-900">{ticket.subject}</p>
                  <p className="mt-1 text-xs text-ink-500">
                    {ticket.ticketRef} · {ticket.category} · {new Date(ticket.createdAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge value={ticket.status.toLowerCase()} />
                  <Button type="button" variant="secondary" size="sm" onClick={() => void viewTicket(ticket.ticketRef)}>
                    View history
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {detailLoading && <p className="mt-4 text-sm text-ink-500">Loading ticket details…</p>}
      {selectedTicket && (
        <Card className="mt-6">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
            <div>
              <p className="font-semibold text-ink-900">{selectedTicket.ticket.subject}</p>
              <p className="mt-1 text-xs text-ink-500">{selectedTicket.ticket.ticketRef}</p>
            </div>
            <Badge value={selectedTicket.ticket.status.toLowerCase()} />
          </div>
          <div className="p-5">
            <p className="whitespace-pre-wrap text-sm text-ink-700">{selectedTicket.ticket.message}</p>
            <h3 className="mt-6 flex items-center gap-2 font-semibold text-ink-900">
              <MessageSquareText size={17} /> History
            </h3>
            <ol className="mt-3 space-y-3">
              {selectedTicket.events.map((event, index) => (
                <li key={`${event.eventType}-${event.createdAt}-${index}`} className="rounded-lg bg-ink-50 p-3">
                  <p className="text-xs font-medium text-ink-600">
                    {event.eventType === 'created'
                      ? 'Ticket opened'
                      : event.eventType === 'status_changed'
                        ? `Status changed to ${event.newStatus?.replaceAll('_', ' ').toLowerCase()}`
                        : `${event.actorName ?? 'Business administrator'} responded`}
                    {' · '}{new Date(event.createdAt).toLocaleString()}
                  </p>
                  {event.message && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-800">{event.message}</p>}
                </li>
              ))}
            </ol>
          </div>
        </Card>
      )}
    </div>
  )
}
