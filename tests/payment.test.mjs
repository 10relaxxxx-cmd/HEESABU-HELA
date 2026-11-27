// Payment callbacks: atomic activation, amount verification, replay safety,
// and no simulated activation reachable in production.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

function stkCallback(checkoutRequestId, { resultCode = 0, amount, receipt = 'QK7X2P9M4N' } = {}) {
  const item = [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }]
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: 'MR-1',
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
  const cb1 = await api(base, 'POST', '/api/subscription/mpesa/callback', { body: stkCallback(checkoutId, { amount: price }) })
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
  const cb2 = await api(base, 'POST', '/api/subscription/mpesa/callback', { body: stkCallback(checkoutId, { amount: price }) })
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
  const cbBad = await api(base, 'POST', '/api/subscription/mpesa/callback', {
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
  const cbFail = await api(base, 'POST', '/api/subscription/mpesa/callback', {
    body: stkCallback(pay3.data.checkoutRequestId, { resultCode: 1032, amount: price }),
  })
  assert.equal(cbFail.status, 200)
  const after4 = (await api(base, 'GET', '/api/subscription', { token })).data
  assert.equal(after4.payments.find((p) => p.mpesa_checkout_request_id === pay3.data.checkoutRequestId).status, 'failed')
  assert.equal(after4.subscription.current_period_end, periodEnd)
})

test('callback secret (when configured) is enforced', async () => {
  process.env.DARAJA_CALLBACK_SECRET = 'shhh'
  try {
    const r = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=wrong', {
      body: { CheckoutRequestID: 'x', ResultCode: 0 },
    })
    assert.equal(r.status, 401)
    const r2 = await api(base, 'POST', '/api/subscription/mpesa/callback?secret=shhh', {
      body: { CheckoutRequestID: 'nonexistent', ResultCode: 0 },
    })
    assert.equal(r2.status, 404) // secret ok, checkout unknown
  } finally {
    delete process.env.DARAJA_CALLBACK_SECRET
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
