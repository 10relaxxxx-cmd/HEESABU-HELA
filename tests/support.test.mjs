import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register } from './helpers.mjs'

delete process.env.RESEND_API_KEY
delete process.env.SUPPORT_EMAIL
delete process.env.SUPPORT_FROM_EMAIL

const { base, server } = await startApp()
after(() => server.close())

test('support ticket validates input and reports missing email configuration', async () => {
  const owner = await register(base)
  const invalid = await api(base, 'POST', '/api/support/tickets', {
    token: owner.token,
    body: { name: '', email: 'not-an-email', subject: '', message: 'short' },
  })
  assert.equal(invalid.status, 400)

  const unconfigured = await api(base, 'POST', '/api/support/tickets', {
    token: owner.token,
    body: {
      name: 'Test Owner',
      email: 'owner@test.co.ke',
      subject: 'Need help',
      message: 'Please help me troubleshoot this issue.',
    },
  })
  assert.equal(unconfigured.status, 503)
})

test('support ticket emails the configured inbox and exposes delivery failures', async () => {
  process.env.RESEND_API_KEY = 'test-api-key'
  process.env.SUPPORT_EMAIL = 'help@example.com'
  process.env.SUPPORT_FROM_EMAIL = 'HESABU HELA <support@example.com>'
  const owner = await register(base)
  const originalFetch = globalThis.fetch
  let emailPayload
  let failDelivery = false

  globalThis.fetch = async (input, init) => {
    if (String(input) === 'https://api.resend.com/emails') {
      emailPayload = JSON.parse(init.body)
      return new Response('{}', { status: failDelivery ? 500 : 200 })
    }
    return originalFetch(input, init)
  }

  try {
    const submitted = await api(base, 'POST', '/api/support/tickets', {
      token: owner.token,
      body: {
        name: 'Test Owner',
        email: 'owner@test.co.ke',
        subject: 'Cannot complete checkout',
        message: 'Checkout fails after I submit a valid sale.',
      },
    })
    assert.equal(submitted.status, 201)
    assert.match(submitted.data.ticketId, /^[0-9a-f-]{36}$/i)
    assert.deepEqual(emailPayload.to, ['help@example.com'])
    assert.equal(emailPayload.reply_to, 'owner@test.co.ke')
    assert.match(emailPayload.text, /Test Biz/)

    failDelivery = true
    const failed = await api(base, 'POST', '/api/support/tickets', {
      token: owner.token,
      body: {
        name: 'Test Owner',
        email: 'owner@test.co.ke',
        subject: 'Another issue',
        message: 'The service is not working as expected.',
      },
    })
    assert.equal(failed.status, 502)
    assert.match(failed.data.error, /try again later/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})
