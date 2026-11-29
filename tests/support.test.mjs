import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import Database from 'better-sqlite3'
import { startApp, api, register } from './helpers.mjs'

delete process.env.RESEND_API_KEY
delete process.env.SUPPORT_EMAIL
delete process.env.SUPPORT_FROM_EMAIL

const { base, server, dbPath } = await startApp()
const db = new Database(dbPath)
after(() => {
  db.close()
  server.close()
})

function ticketBody(overrides = {}) {
  return {
    name: 'Test Owner',
    email: 'owner@test.co.ke',
    subject: 'Need help',
    message: 'Please help me troubleshoot this issue.',
    category: 'general',
    idempotencyKey: randomUUID(),
    ...overrides,
  }
}

function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

test('support ticket submission validates and persists session-derived identity', async () => {
  const owner = await register(base)
  const invalid = await api(base, 'POST', '/api/support/tickets', {
    token: owner.token,
    body: ticketBody({ email: 'not-an-email', category: 'forged' }),
  })
  assert.equal(invalid.status, 400)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM support_tickets').get().count, 0)

  const saved = await api(base, 'POST', '/api/support/tickets', {
    token: owner.token,
    body: ticketBody({
      businessId: 999999,
      userId: 999999,
    }),
  })
  assert.equal(saved.status, 201)
  assert.match(saved.data.ticketRef, /^HH-[0-9A-F-]{36}$/)
  assert.equal(saved.data.notificationStatus, 'not_configured')

  const stored = db.prepare(`
    SELECT t.business_id, t.created_by_user_id, t.contact_email, t.subject, t.category,
           t.priority, t.status, s.user_id AS session_user_id
    FROM support_tickets t
    JOIN sessions s ON s.token_hash = ?
    WHERE t.ticket_ref = ?
  `).get(hashToken(owner.token), saved.data.ticketRef)
  assert.equal(stored.business_id, owner.business.id)
  assert.equal(stored.created_by_user_id, stored.session_user_id)
  assert.equal(stored.contact_email, 'owner@test.co.ke')
  assert.equal(stored.subject, 'Need help')
  assert.equal(stored.category, 'general')
  assert.equal(stored.priority, 'NORMAL')
  assert.equal(stored.status, 'OPEN')
})

test('missing email configuration does not prevent persistence and retries do not duplicate tickets', async () => {
  const owner = await register(base)
  const body = ticketBody({ idempotencyKey: 'same-ticket-key-0001' })
  const first = await api(base, 'POST', '/api/support/tickets', { token: owner.token, body })
  const retry = await api(base, 'POST', '/api/support/tickets', { token: owner.token, body })

  assert.equal(first.status, 201)
  assert.equal(first.data.notificationStatus, 'not_configured')
  assert.equal(retry.status, 200)
  assert.equal(retry.data.duplicate, true)
  assert.equal(retry.data.ticketRef, first.data.ticketRef)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM support_tickets WHERE idempotency_key = ?')
    .get('same-ticket-key-0001').count, 1)
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM support_ticket_events e
    JOIN support_tickets t ON t.id = e.ticket_id
    WHERE t.idempotency_key = ? AND e.event_type = 'created'
  `).get('same-ticket-key-0001').count, 1)
})

test('ticket references are unique and failed Resend delivery preserves tickets without duplicate mail', async () => {
  process.env.RESEND_API_KEY = 'test-api-key'
  process.env.SUPPORT_EMAIL = 'help@example.com'
  process.env.SUPPORT_FROM_EMAIL = 'HESABU HELA <support@example.com>'
  const owner = await register(base)
  const originalFetch = globalThis.fetch
  let emailCalls = 0
  let emailPayload
  globalThis.fetch = async (input, init) => {
    if (String(input) !== 'https://api.resend.com/emails') return originalFetch(input, init)
    emailCalls++
    emailPayload = JSON.parse(init.body)
    return new Response('{}', { status: 500 })
  }

  try {
    const body = ticketBody({ idempotencyKey: 'delivery-failure-key-01' })
    const first = await api(base, 'POST', '/api/support/tickets', { token: owner.token, body })
    const retry = await api(base, 'POST', '/api/support/tickets', { token: owner.token, body })
    const second = await api(base, 'POST', '/api/support/tickets', {
      token: owner.token,
      body: ticketBody({ idempotencyKey: 'delivery-failure-key-02' }),
    })

    assert.equal(first.status, 201)
    assert.equal(first.data.notificationStatus, 'failed')
    assert.equal(retry.status, 200)
    assert.equal(retry.data.ticketRef, first.data.ticketRef)
    assert.equal(second.status, 201)
    assert.notEqual(second.data.ticketRef, first.data.ticketRef)
    assert.equal(emailCalls, 2)
    assert.deepEqual(emailPayload.to, ['help@example.com'])
    assert.equal(emailPayload.reply_to, 'owner@test.co.ke')
    assert.match(emailPayload.text, /Test Biz/)
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM support_tickets
      WHERE idempotency_key IN ('delivery-failure-key-01', 'delivery-failure-key-02')
    `).get().count, 2)
    assert.equal(db.prepare(
      `SELECT COUNT(*) AS count FROM support_tickets
       WHERE notification_status = 'failed'
       AND idempotency_key IN ('delivery-failure-key-01', 'delivery-failure-key-02')`
    ).get().count, 2)
  } finally {
    globalThis.fetch = originalFetch
    delete process.env.RESEND_API_KEY
    delete process.env.SUPPORT_EMAIL
    delete process.env.SUPPORT_FROM_EMAIL
  }
})

test('ticket history is authenticated and scoped to the current business', async () => {
  const businessA = await register(base, { businessName: 'Support A' })
  const businessB = await register(base, { businessName: 'Support B' })
  const ticketA = await api(base, 'POST', '/api/support/tickets', {
    token: businessA.token,
    body: ticketBody({ idempotencyKey: 'tenant-ticket-key-a' }),
  })
  const ticketB = await api(base, 'POST', '/api/support/tickets', {
    token: businessB.token,
    body: ticketBody({ idempotencyKey: 'tenant-ticket-key-b' }),
  })

  assert.equal((await api(base, 'GET', '/api/support/tickets')).status, 401)
  assert.equal((await api(base, 'GET', '/api/support/tickets', { token: businessA.token })).data.length, 1)
  assert.equal((await api(base, 'GET', '/api/support/tickets', { token: businessB.token })).data.length, 1)
  assert.equal((await api(base, 'GET', `/api/support/tickets/${ticketA.data.ticketRef}`, { token: businessA.token })).status, 200)
  assert.equal((await api(base, 'GET', `/api/support/tickets/${ticketA.data.ticketRef}`, { token: businessB.token })).status, 404)
  assert.equal((await api(base, 'PUT', `/api/support/tickets/${ticketA.data.ticketRef}/status`, {
    token: businessB.token,
    body: { status: 'CLOSED' },
  })).status, 404)
  assert.equal((await api(base, 'POST', `/api/support/tickets/${ticketA.data.ticketRef}/responses`, {
    token: businessB.token,
    body: { message: 'This forged cross-business response must not be stored.', idempotencyKey: randomUUID() },
  })).status, 404)
  assert.ok(ticketB.data.ticketRef)
})

test('business administrators can update statuses and add idempotent responses; other roles cannot', async () => {
  const owner = await register(base, { businessName: 'Support Admin Mart' })
  const ticket = await api(base, 'POST', '/api/support/tickets', {
    token: owner.token,
    body: ticketBody({ idempotencyKey: 'admin-response-ticket-key' }),
  })
  const inviteEmail = `support-cashier-${Date.now()}@test.co.ke`
  const invitation = await api(base, 'POST', '/api/employees', {
    token: owner.token,
    body: { email: inviteEmail, full_name: 'Support Cashier', role: 'cashier' },
  })
  await api(base, 'POST', `/api/employees/${invitation.data.id}/toggle-status`, { token: owner.token })
  await register(base, { email: inviteEmail, businessName: 'Cashier Home Business' })
  const cashierLogin = await api(base, 'POST', '/api/auth/login', {
    body: { email: inviteEmail, password: 'secret123', businessId: owner.business.id },
  })
  assert.equal(cashierLogin.status, 200)

  const statusUrl = `/api/support/tickets/${ticket.data.ticketRef}/status`
  const responseUrl = `/api/support/tickets/${ticket.data.ticketRef}/responses`
  assert.equal((await api(base, 'PUT', statusUrl, {
    token: cashierLogin.data.token,
    body: { status: 'IN_PROGRESS' },
  })).status, 403)
  assert.equal((await api(base, 'POST', responseUrl, {
    token: cashierLogin.data.token,
    body: { message: 'Not authorized to respond to support tickets.', idempotencyKey: randomUUID() },
  })).status, 403)
  assert.equal((await api(base, 'PUT', statusUrl, {
    token: owner.token,
    body: { status: 'INVALID' },
  })).status, 400)

  process.env.RESEND_API_KEY = 'test-api-key'
  process.env.SUPPORT_EMAIL = 'help@example.com'
  process.env.SUPPORT_FROM_EMAIL = 'HESABU HELA <support@example.com>'
  const originalFetch = globalThis.fetch
  let emailCalls = 0
  let emailPayload
  globalThis.fetch = async (input, init) => {
    if (String(input) !== 'https://api.resend.com/emails') return originalFetch(input, init)
    emailCalls++
    emailPayload = JSON.parse(init.body)
    return new Response('{}', { status: 200 })
  }
  try {
    const status = await api(base, 'PUT', statusUrl, {
      token: owner.token,
      body: { status: 'RESOLVED' },
    })
    assert.equal(status.status, 200)
    assert.equal(status.data.status, 'RESOLVED')

    const replyBody = {
      message: 'We have reviewed your issue and applied a fix.',
      idempotencyKey: 'admin-response-key-0001',
    }
    const reply = await api(base, 'POST', responseUrl, { token: owner.token, body: replyBody })
    const duplicate = await api(base, 'POST', responseUrl, { token: owner.token, body: replyBody })
    assert.equal(reply.status, 201)
    assert.equal(reply.data.notificationStatus, 'sent')
    assert.equal(duplicate.status, 200)
    assert.equal(duplicate.data.duplicate, true)
    assert.equal(emailCalls, 1)
    assert.deepEqual(emailPayload.to, ['owner@test.co.ke'])

    const details = await api(base, 'GET', `/api/support/tickets/${ticket.data.ticketRef}`, { token: owner.token })
    assert.equal(details.data.ticket.status, 'RESOLVED')
    assert.ok(details.data.ticket.resolvedAt)
    assert.ok(details.data.events.some((event) => event.eventType === 'status_changed' && event.newStatus === 'RESOLVED'))
    assert.ok(details.data.events.some((event) => event.eventType === 'response_added' && event.message === replyBody.message))
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM support_ticket_events e
      JOIN support_tickets t ON t.id = e.ticket_id
      WHERE e.event_type = 'response_added' AND t.ticket_ref = ?
    `).get(ticket.data.ticketRef).count, 1)
  } finally {
    globalThis.fetch = originalFetch
    delete process.env.RESEND_API_KEY
    delete process.env.SUPPORT_EMAIL
    delete process.env.SUPPORT_FROM_EMAIL
  }
})
