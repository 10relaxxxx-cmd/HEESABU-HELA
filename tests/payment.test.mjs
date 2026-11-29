// Payment callbacks: atomic activation, amount verification, replay safety,
// and no simulated activation reachable in production.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { startApp, api, register } from './helpers.mjs'

const { base, server, dbPath } = await startApp()
after(() => server.close())

function stkCallback(checkoutRequestId, { resultCode = 0, amount, receipt = 'QK7X2P9M4N', merchantRequestId = 'MR-1', includeAmount = true, includeReceipt = true } = {}) {
  const item = [
    ...(includeAmount ? [{ Name: 'Amount', Value: amount }] : []),
    ...(includeReceipt ? [{ Name: 'MpesaReceiptNumber', Value: receipt }] : []),
  ]
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: merchantRequestId,
        CheckoutRequestID: checkoutRequestId,
        ResultCode: resultCode,
        ResultDesc: resultCode === 0 ? 'Success' : 'Failed',
        CallbackMetadata: { Item: item },
      },
    },
  }
}

test('verified callback activates the subscription exactly once (replay-safe)', async () => {
  const owner = await register(base, { businessName: 'Payments Mart' })
  const token = owner.token

  const before = (await api(base, 'GET', '/api/subscription', { token })).data
  assert.equal(before.subscription.status, 'trial')
  const price = Number(before.plan.monthly_price_kes)

  // Start a payment (dev simulator holds it in 'processing' for 60s)
  const pay = await api(base, 'POST', '/api/subscription/pay', {
    token,
    body: { planId: before.plan.id, phoneNumber: '0712345678' },
  })
  assert.equal(pay.status, 202)
  assert.equal(pay.data.simulated, true)
  const checkoutId = pay.data.checkoutRequestId

  // Callback with the CORRECT amount → activates atomically
  const cb1 = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', { body: stkCallback(checkoutId, { amount: price }) })
  assert.equal(cb1.status, 200)
  assert.equal(cb1.data.ResultCode, 0)

  const after1 = (await api(base, 'GET', '/api/subscription', { token })).data
  assert.equal(after1.subscription.status, 'active')
  assert.ok(after1.subscription.current_period_end, 'period end set')
  const periodEnd = after1.subscription.current_period_end
  const payment = after1.payments.find((p) => p.mpesa_checkout_request_id === checkoutId)
  assert.equal(payment.status, 'completed')
  assert.equal(payment.mpesa_receipt_number, 'QK7X2P9M4N')

  // REPLAY the identical callback → acknowledged but NOTHING changes
  const cb2 = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', { body: stkCallback(checkoutId, { amount: price }) })
  assert.equal(cb2.status, 200)
  assert.equal(cb2.data.ResultCode, 0)
  const after2 = (await api(base, 'GET', '/api/subscription', { token })).data
  assert.equal(after2.subscription.current_period_end, periodEnd, 'replay must NOT extend the period')
  assert.equal(after2.subscription.status, 'active')

  // A new payment with a WRONG amount → recorded as failed, no activation change
  const pay2 = await api(base, 'POST', '/api/subscription/pay', {
    token,
    body: { planId: before.plan.id, phoneNumber: '0712345678' },
  })
  assert.equal(pay2.status, 202)
  const cbBad = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
    body: stkCallback(pay2.data.checkoutRequestId, { amount: 1 }),
  })
  assert.equal(cbBad.status, 200)
  const after3 = (await api(base, 'GET', '/api/subscription', { token })).data
  const failedPayment = after3.payments.find((p) => p.mpesa_checkout_request_id === pay2.data.checkoutRequestId)
  assert.equal(failedPayment.status, 'failed', 'amount mismatch marks the payment failed')
  assert.equal(after3.subscription.current_period_end, periodEnd, 'failed callback never activates')

  // Failed STK result (ResultCode ≠ 0) is also recorded, not activated
  const pay3 = await api(base, 'POST', '/api/subscription/pay', {
    token,
    body: { planId: before.plan.id, phoneNumber: '0712345678' },
  })
  const cbFail = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
    body: stkCallback(pay3.data.checkoutRequestId, { resultCode: 1032, amount: price }),
  })
  assert.equal(cbFail.status, 200)
  const after4 = (await api(base, 'GET', '/api/subscription', { token })).data
  assert.equal(after4.payments.find((p) => p.mpesa_checkout_request_id === pay3.data.checkoutRequestId).status, 'failed')
  assert.equal(after4.subscription.current_period_end, periodEnd)
})

test('callback secret is mandatory and enforced', async () => {
  const configuredSecret = process.env.DARAJA_CALLBACK_SECRET
  process.env.DARAJA_CALLBACK_SECRET = 'different-test-callback-secret-0123456789'
  try {
    const r = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=wrong', {
      body: { CheckoutRequestID: 'x', ResultCode: 0 },
    })
    assert.equal(r.status, 401)
    const r2 = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=different-test-callback-secret-0123456789', {
      body: { CheckoutRequestID: 'nonexistent', ResultCode: 0 },
    })
    assert.equal(r2.status, 404) // secret ok, checkout unknown
    delete process.env.DARAJA_CALLBACK_SECRET
    const r3 = await api(base, 'POST', '/api/subscription/mpesa/callback', {
      body: { CheckoutRequestID: 'x', ResultCode: 0 },
    })
    assert.equal(r3.status, 503)
  } finally {
    process.env.DARAJA_CALLBACK_SECRET = configuredSecret
  }
})

test('successful callback requires a valid amount and receipt before activation', async () => {
  const owner = await register(base, { businessName: 'Required Fields Mart' })
  const subscription = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  const payment = await api(base, 'POST', '/api/subscription/pay', {
    token: owner.token,
    body: { planId: subscription.plan.id, phoneNumber: '0712345678' },
  })
  const url = '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef'

  const missingAmount = await api(base, 'POST', url, {
    body: stkCallback(payment.data.checkoutRequestId, { includeAmount: false }),
  })
  assert.equal(missingAmount.status, 400)
  const missingReceipt = await api(base, 'POST', url, {
    body: stkCallback(payment.data.checkoutRequestId, { amount: subscription.plan.monthly_price_kes, includeReceipt: false }),
  })
  assert.equal(missingReceipt.status, 400)

  const unchanged = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  assert.equal(unchanged.subscription.status, 'trial')
  assert.equal(unchanged.payments[0].status, 'processing')
})

test('payment completion rolls back if subscription activation fails', async () => {
  const owner = await register(base, { businessName: 'Atomic Payment Mart' })
  const subscription = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  const payment = await api(base, 'POST', '/api/subscription/pay', {
    token: owner.token,
    body: { planId: subscription.plan.id, phoneNumber: '0712345678' },
  })

  const testDb = new Database(dbPath)
  testDb.exec(`
    CREATE TRIGGER reject_subscription_activation
    BEFORE UPDATE ON subscriptions
    BEGIN
      SELECT RAISE(ABORT, 'forced activation failure');
    END
  `)
  try {
    const callback = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: stkCallback(payment.data.checkoutRequestId, {
        amount: subscription.plan.monthly_price_kes,
        receipt: 'ATOMIC123',
      }),
    })
    assert.equal(callback.status, 500)
    const paymentStatus = testDb.prepare('SELECT status FROM payment_transactions WHERE mpesa_checkout_request_id = ?')
      .get(payment.data.checkoutRequestId)
    const subscriptionStatus = testDb.prepare('SELECT status FROM subscriptions WHERE business_id = ?')
      .get(owner.business.id)
    assert.equal(paymentStatus.status, 'processing', 'payment update must roll back with subscription failure')
    assert.equal(subscriptionStatus.status, 'trial', 'subscription remains unchanged')
  } finally {
    testDb.exec('DROP TRIGGER IF EXISTS reject_subscription_activation')
    testDb.close()
  }
})

test('production refuses simulated payment activation (501 without Daraja config)', async () => {
  const owner = await register(base, { businessName: 'Prod Gate Mart' })
  const before = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  const prevEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    const pay = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: before.plan.id, phoneNumber: '0712345678' },
    })
    assert.equal(pay.status, 501, 'simulated activation must be unreachable in production')
    assert.match(pay.data.error, /not configured/i)
  } finally {
    process.env.NODE_ENV = prevEnv
  }
  // Nothing was created/activated
  const after = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  assert.equal(after.subscription.status, 'trial')
  assert.equal(after.payments.length, 0)
})

test('live Daraja configuration is refused before any provider request', async () => {
  const owner = await register(base, { businessName: 'Live Payment Gate Mart' })
  const subscription = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  const keys = [
    'DARAJA_ENV',
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
    'DARAJA_CALLBACK_URL',
    'DARAJA_CALLBACK_SECRET',
  ]
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const previousFetch = globalThis.fetch
  let providerRequests = 0
  Object.assign(process.env, {
    DARAJA_ENV: 'production',
    DARAJA_CONSUMER_KEY: 'test-live-consumer-key',
    DARAJA_CONSUMER_SECRET: 'test-live-consumer-secret',
    DARAJA_SHORTCODE: '123456',
    DARAJA_PASSKEY: 'test-live-passkey',
    DARAJA_CALLBACK_URL: 'https://api.example.test/api/subscription/mpesa/callback',
    DARAJA_CALLBACK_SECRET: 'test-live-callback-secret-0123456789abcdef',
  })
  globalThis.fetch = (input, init) => {
    if (new URL(input, base).origin === new URL(base).origin) return previousFetch(input, init)
    providerRequests += 1
    throw new Error('Provider requests must not be made')
  }
  try {
    const response = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: subscription.plan.id, phoneNumber: '0712345678' },
    })
    assert.equal(response.status, 503)
    assert.match(response.data.error, /disabled in this phase/i)
    assert.equal(providerRequests, 0)
  } finally {
    globalThis.fetch = previousFetch
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  }
})

test('sandbox STK requests and callbacks use Daraja OAuth and server-side reconciliation', async () => {
  const keys = [
    'DARAJA_ENV',
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
    'DARAJA_CALLBACK_URL',
    'DARAJA_CALLBACK_SECRET',
  ]
  const previousEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const originalFetch = globalThis.fetch
  const darajaRequests = []
  const queryResultCodes = new Map()
  let pushCount = 0
  Object.assign(process.env, {
    DARAJA_ENV: 'sandbox',
    DARAJA_CONSUMER_KEY: 'sandbox-test-consumer-key',
    DARAJA_CONSUMER_SECRET: 'sandbox-test-consumer-secret',
    DARAJA_SHORTCODE: '174379',
    DARAJA_PASSKEY: 'sandbox-test-passkey',
    DARAJA_CALLBACK_URL: 'https://api.example.test/api/subscription/mpesa/callback',
    DARAJA_CALLBACK_SECRET: 'test-callback-secret-0123456789abcdef',
  })

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input)
    if (url.hostname.endsWith('safaricom.co.ke')) {
      const request = { url: url.toString(), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body }
      darajaRequests.push(request)
      if (url.pathname === '/oauth/v1/generate') {
        return new Response(JSON.stringify({ access_token: 'sandbox-test-access-token' }), { status: 200 })
      }
      if (url.pathname === '/mpesa/stkpush/v1/processrequest') {
        const testDb = new Database(dbPath)
        const pending = testDb.prepare(
          "SELECT status, mpesa_checkout_request_id FROM payment_transactions WHERE status = 'pending' ORDER BY id DESC LIMIT 1",
        ).get()
        testDb.close()
        assert.equal(pending.status, 'pending')
        assert.equal(pending.mpesa_checkout_request_id, null)
        pushCount += 1
        return new Response(JSON.stringify({
          ResponseCode: '0',
          CheckoutRequestID: `ws_CO_sandbox_${pushCount}`,
          MerchantRequestID: `MR-${pushCount}`,
        }), { status: 200 })
      }
      if (url.pathname === '/mpesa/stkpushquery/v1/query') {
        const query = JSON.parse(request.body)
        const resultCode = queryResultCodes.get(query.CheckoutRequestID) ?? 0
        return new Response(JSON.stringify({ ResponseCode: '0', ResultCode: String(resultCode) }), { status: 200 })
      }
      throw new Error('Unexpected mocked Daraja endpoint')
    }
    return originalFetch(input, init)
  }

  try {
    const owner = await register(base, { businessName: 'Sandbox Daraja Mart' })
    const before = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
    const startedAt = new Date()
    const payment = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: before.plan.id, phoneNumber: '+254712345678' },
    })
    assert.equal(payment.status, 202)
    assert.equal(payment.data.simulated, false)
    assert.equal(JSON.stringify(payment.data).includes('sandbox-test-consumer-secret'), false)

    const stk = darajaRequests.find((request) => new URL(request.url).pathname === '/mpesa/stkpush/v1/processrequest')
    const stkBody = JSON.parse(stk.body)
    assert.match(stk.url, /^https:\/\/sandbox\.safaricom\.co\.ke\//)
    assert.equal(stkBody.BusinessShortCode, '174379')
    assert.equal(stkBody.PartyA, '254712345678')
    assert.equal(stkBody.PhoneNumber, '254712345678')
    assert.equal(stkBody.Amount, before.plan.monthly_price_kes)
    assert.match(stkBody.Timestamp, /^\d{14}$/)
    assert.equal(
      Buffer.from(stkBody.Password, 'base64').toString(),
      `174379sandbox-test-passkey${stkBody.Timestamp}`,
    )
    assert.equal(new URL(stkBody.CallBackURL).searchParams.get('secret'), process.env.DARAJA_CALLBACK_SECRET)
    assert.equal(stk.headers.Authorization, 'Bearer sandbox-test-access-token')

    const testDb = new Database(dbPath)
    const storedPayment = testDb.prepare(
      'SELECT status, mpesa_checkout_request_id, mpesa_merchant_request_id FROM payment_transactions WHERE id = ?',
    ).get(payment.data.paymentId)
    testDb.close()
    assert.equal(storedPayment.status, 'processing')
    assert.equal(storedPayment.mpesa_checkout_request_id, 'ws_CO_sandbox_1')
    assert.equal(storedPayment.mpesa_merchant_request_id, 'MR-1')

    const wrongMerchant = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: stkCallback(payment.data.checkoutRequestId, {
        amount: before.plan.monthly_price_kes,
        merchantRequestId: 'MR-wrong',
      }),
    })
    assert.equal(wrongMerchant.status, 400)

    const callbackBody = stkCallback(payment.data.checkoutRequestId, {
      amount: before.plan.monthly_price_kes,
      receipt: 'SANDBOX1',
      merchantRequestId: 'MR-1',
    })
    const callback = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: callbackBody,
    })
    assert.equal(callback.status, 200)
    assert.equal(darajaRequests.filter((request) => new URL(request.url).pathname === '/oauth/v1/generate').length, 2)
    const query = darajaRequests.find((request) => new URL(request.url).pathname === '/mpesa/stkpushquery/v1/query')
    assert.equal(JSON.parse(query.body).CheckoutRequestID, payment.data.checkoutRequestId)

    const after = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
    assert.equal(after.subscription.status, 'active')
    assert.equal(after.subscription.plan_id, before.plan.id)
    const expectedEnd = new Date(startedAt)
    expectedEnd.setMonth(expectedEnd.getMonth() + 1)
    assert.ok(Math.abs(new Date(after.subscription.current_period_end) - expectedEnd) < 10000)
    assert.equal(after.payments[0].raw_callback, undefined)
    assert.equal(after.payments[0].mpesa_merchant_request_id, undefined)

    const replay = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: callbackBody,
    })
    assert.equal(replay.status, 200)
    const afterReplay = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
    assert.equal(afterReplay.subscription.current_period_end, after.subscription.current_period_end)
    const duplicatePayment = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: before.plan.id, phoneNumber: '0712345678' },
    })
    assert.equal(duplicatePayment.status, 202)
    const reusedReceipt = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: stkCallback(duplicatePayment.data.checkoutRequestId, {
        amount: before.plan.monthly_price_kes,
        receipt: 'SANDBOX1',
        merchantRequestId: 'MR-2',
      }),
    })
    assert.equal(reusedReceipt.status, 409)
    const afterDuplicateReceipt = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
    assert.equal(afterDuplicateReceipt.subscription.current_period_end, after.subscription.current_period_end)

    const cancelledPayment = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: before.plan.id, phoneNumber: '0712345679' },
    })
    assert.equal(cancelledPayment.status, 202)
    const cancelledCallback = {
      Body: {
        stkCallback: {
          MerchantRequestID: 'MR-3',
          CheckoutRequestID: cancelledPayment.data.checkoutRequestId,
          ResultCode: 1032,
          ResultDesc: 'Request cancelled by user',
        },
      },
    }
    const unverifiedCancellation = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: cancelledCallback,
    })
    assert.equal(unverifiedCancellation.status, 503)
    queryResultCodes.set(cancelledPayment.data.checkoutRequestId, 1032)
    const verifiedCancellation = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=test-callback-secret-0123456789abcdef', {
      body: cancelledCallback,
    })
    assert.equal(verifiedCancellation.status, 200)
    const afterCancellation = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
    assert.equal(afterCancellation.subscription.current_period_end, after.subscription.current_period_end)
    assert.equal(afterCancellation.payments.find(
      (record) => record.mpesa_checkout_request_id === cancelledPayment.data.checkoutRequestId,
    ).status, 'failed')

    const verifyDb = new Database(dbPath)
    const rawCallback = verifyDb.prepare(
      'SELECT raw_callback FROM payment_transactions WHERE id = ?',
    ).get(payment.data.paymentId)
    verifyDb.close()
    assert.deepEqual(JSON.parse(rawCallback.raw_callback), callbackBody)
  } finally {
    globalThis.fetch = originalFetch
    for (const key of keys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
  }
})

test('sandbox configuration rejects non-sandbox shortcodes before making requests', async () => {
  const keys = [
    'DARAJA_ENV',
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
    'DARAJA_CALLBACK_URL',
    'DARAJA_CALLBACK_SECRET',
  ]
  const previousEnv = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const owner = await register(base, { businessName: 'Invalid Sandbox Mart' })
  const subscription = (await api(base, 'GET', '/api/subscription', { token: owner.token })).data
  Object.assign(process.env, {
    DARAJA_ENV: 'sandbox',
    DARAJA_CONSUMER_KEY: 'sandbox-test-consumer-key',
    DARAJA_CONSUMER_SECRET: 'sandbox-test-consumer-secret',
    DARAJA_SHORTCODE: '3628028',
    DARAJA_PASSKEY: 'sandbox-test-passkey',
    DARAJA_CALLBACK_URL: 'https://api.example.test/api/subscription/mpesa/callback',
    DARAJA_CALLBACK_SECRET: 'test-callback-secret-0123456789abcdef',
  })
  try {
    const payment = await api(base, 'POST', '/api/subscription/pay', {
      token: owner.token,
      body: { planId: subscription.plan.id, phoneNumber: '0712345678' },
    })
    assert.equal(payment.status, 503)
    assert.match(payment.data.error, /shortcode 174379/)
  } finally {
    for (const key of keys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
  }
})
