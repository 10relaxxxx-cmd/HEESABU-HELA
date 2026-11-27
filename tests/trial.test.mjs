// Trials: exactly 30 days at registration; expiry flips server-side and
// restricts mutations while reads stay available.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

test('registration grants exactly a 30-day trial', async () => {
  const owner = await register(base, { businessName: 'Trial Mart' })
  assert.ok(owner.trialEndsAt, 'trial end returned')
  const days = (new Date(owner.trialEndsAt).getTime() - Date.now()) / 86400000
  assert.ok(days > 29.9 && days <= 30.05, `trial must be 30 days, got ${days.toFixed(2)}`)
})

test('expired trial is enforced server-side (restricted mode)', async () => {
  const owner = await register(base, { businessName: 'Expiry Mart' })
  const token = owner.token

  // Active trial: mutations allowed
  const prod = await createProduct(base, token, { name: 'Pre-expiry', sku: 'PRE-EXP-1' })
  await setStock(base, token, prod.id, 3)
  const boot0 = (await api(base, 'GET', '/api/bootstrap', { token })).data
  assert.equal(boot0.subscription.status, 'trial')
  assert.equal(boot0.restricted, false)

  // Age the trial past its end (direct DB — same store the server reads)
  const { db } = await import('../server/db.js')
  db.prepare("UPDATE subscriptions SET trial_ends_at = datetime('now', '-1 day') WHERE business_id = ?")
    .run(boot0.business.id)

  // Bootstrap now reports expired + restricted
  const boot1 = (await api(base, 'GET', '/api/bootstrap', { token })).data
  assert.equal(boot1.subscription.status, 'expired', 'server flips trial → expired')
  assert.equal(boot1.restricted, true)

  // Reads keep working — data is safe
  const reads = await api(base, 'GET', '/api/products', { token })
  assert.equal(reads.status, 200)
  assert.equal((await api(base, 'GET', '/api/sales', { token })).status, 200)

  // Mutations are blocked with an explicit code
  const blocked = [
    await api(base, 'POST', '/api/products', { token, body: { name: 'Blocked', sku: 'BLK-1', cost_price: 1, selling_price: 2 } }),
    await api(base, 'POST', '/api/sales/checkout', {
      token,
      body: {
        branchId: boot1.branches[0].id,
        items: [{ product_id: prod.id, quantity: 1, discount_amount: 0 }],
        payments: [{ method: 'cash', amount: 100 }],
        discountTotal: 0,
        idempotencyKey: 'exp-1',
      },
    }),
    await api(base, 'POST', '/api/inventory/adjust', { token, body: { productId: prod.id, movementType: 'received', quantity: 5 } }),
    await api(base, 'PUT', '/api/settings/business', { token, body: { name: 'Nope' } }),
  ]
  for (const r of blocked) {
    assert.equal(r.status, 403, `expected 403, got ${r.status}`)
    assert.equal(r.data.code, 'SUBSCRIPTION_EXPIRED')
  }

  // Stock untouched by blocked checkout
  const products = (await api(base, 'GET', '/api/products', { token })).data
  assert.equal(Number(products.find((p) => p.id === prod.id).stock_quantity), 3)

  // Renewal (pay) remains possible while restricted — that is how you recover
  const sub = (await api(base, 'GET', '/api/subscription', { token })).data
  const pay = await api(base, 'POST', '/api/subscription/pay', {
    token,
    body: { planId: sub.plan.id, phoneNumber: '0712345678' },
  })
  assert.equal(pay.status, 202, 'expired businesses must still be able to pay')
})
