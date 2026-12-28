// Trials: exactly 7 days for new registrations; expiry is enforced server-side.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, registerBody, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
const { db } = await import('../server/db.js')
after(() => server.close())

test('registration grants exactly a 7-day trial from the server-generated start time', async () => {
  const owner = await register(base, {
    businessName: 'Trial Mart',
    trialStartedAt: '2000-01-01T00:00:00.000Z',
    trialEndsAt: '2099-01-01T00:00:00.000Z',
  })
  assert.ok(owner.trialEndsAt, 'trial end returned')
  assert.ok(owner.trialStartedAt, 'trial start returned')
  assert.equal(
    Date.parse(owner.trialEndsAt) - Date.parse(owner.trialStartedAt),
    7 * 24 * 60 * 60 * 1000,
    'server-generated trial timestamps must span exactly 7 days',
  )
  const bootstrap = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  assert.equal(bootstrap.subscription.created_at, owner.trialStartedAt)
  assert.equal(bootstrap.restricted, false)
})

test('existing 30-day trials keep their expiry and remain usable until then', async () => {
  const owner = await register(base, { businessName: 'Legacy Trial Mart' })
  const trialStartedAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
  const originalExpiry = new Date(Date.parse(trialStartedAt) + 30 * 24 * 60 * 60 * 1000).toISOString()

  db.prepare('UPDATE subscriptions SET created_at = ?, trial_ends_at = ? WHERE business_id = ?')
    .run(trialStartedAt, originalExpiry, owner.business.id)

  const bootstrap = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  assert.equal(bootstrap.restricted, false)
  assert.equal(bootstrap.subscription.trial_ends_at, originalExpiry)
  assert.equal(
    db.prepare('SELECT trial_ends_at FROM subscriptions WHERE business_id = ?')
      .get(owner.business.id).trial_ends_at,
    originalExpiry,
  )
})

test('duplicate registration cannot reset an existing trial', async () => {
  const email = 'trial-repeat@example.test'
  const owner = await register(base, { email, businessName: 'Trial Once Mart' })
  const before = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data.subscription.trial_ends_at

  const duplicate = await api(base, 'POST', '/api/auth/register', {
    body: registerBody({
      email,
      businessName: 'Trial Reset Attempt',
      trialEndsAt: '2099-01-01T00:00:00.000Z',
    }),
  })
  assert.equal(duplicate.status, 409)
  const after = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data.subscription.trial_ends_at
  assert.equal(after, before)
})

test('missing, malformed, or extended trial dates fail closed', async () => {
  const owner = await register(base, { businessName: 'Trial Date Validation Mart' })
  const createdAt = db.prepare('SELECT created_at FROM subscriptions WHERE business_id = ?')
    .get(owner.business.id).created_at
  const startedAt = Date.parse(createdAt)

  db.prepare('UPDATE subscriptions SET trial_ends_at = NULL WHERE business_id = ?')
    .run(owner.business.id)
  let blocked = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.data.reason, 'TRIAL_INVALID')

  db.prepare('UPDATE subscriptions SET trial_ends_at = ? WHERE business_id = ?')
    .run('not-a-timestamp', owner.business.id)
  blocked = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.data.reason, 'TRIAL_INVALID')

  db.prepare('UPDATE subscriptions SET trial_ends_at = ? WHERE business_id = ?')
    .run(new Date(startedAt + 31 * 24 * 60 * 60 * 1000).toISOString(), owner.business.id)
  blocked = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.data.code, 'SUBSCRIPTION_INVALID')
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
  db.prepare(`
    UPDATE subscriptions
    SET created_at = datetime('now', '-31 days'),
        trial_ends_at = datetime('now', '-1 day')
    WHERE business_id = ?
  `)
    .run(boot0.business.id)

  // Bootstrap now reports expired + restricted
  const boot1 = (await api(base, 'GET', '/api/bootstrap', { token })).data
  assert.equal(boot1.subscription.status, 'expired', 'server flips trial → expired')
  assert.equal(boot1.restricted, true)
  assert.equal(boot1.restrictionReason, 'TRIAL_EXPIRED')

  // Protected business reads and writes are blocked consistently.
  const blocked = [
    await api(base, 'GET', '/api/products', { token }),
    await api(base, 'GET', '/api/sales', { token }),
    await api(base, 'GET', '/api/dashboard', { token }),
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
  for (const response of blocked) {
    assert.equal(response.status, 403)
    assert.equal(response.data.code, 'SUBSCRIPTION_EXPIRED')
    assert.equal(response.data.reason, 'TRIAL_EXPIRED')
    assert.equal(typeof response.data.error, 'string')
  }

  // Public, support, bootstrap, and renewal paths remain accessible.
  assert.equal((await api(base, 'GET', '/api/health')).status, 200)
  assert.equal((await api(base, 'GET', '/api/plans')).status, 200)
  assert.equal((await api(base, 'GET', '/api/stats')).status, 200)
  assert.equal((await api(base, 'GET', '/api/subscription', { token })).status, 200)
  assert.equal((await api(base, 'GET', '/api/support/tickets', { token })).status, 200)
  const ticket = await api(base, 'POST', '/api/support/tickets', {
    token,
    body: {
      name: 'Expired Trial User',
      email: 'expired@example.test',
      subject: 'Need billing help',
      message: 'Please help me renew my subscription.',
      category: 'billing',
      idempotencyKey: 'expired-trial-support-1',
    },
  })
  assert.equal(ticket.status, 201)

  // Blocked checkout must not change stock.
  assert.equal(
    Number(db.prepare('SELECT stock_quantity FROM products WHERE id = ? AND business_id = ?').get(prod.id, boot1.business.id).stock_quantity),
    3,
  )

  // Renewal (pay) remains possible while restricted — that is how you recover.
  const sub = (await api(base, 'GET', '/api/subscription', { token })).data
  const pay = await api(base, 'POST', '/api/subscription/pay', {
    token,
    body: { planId: sub.plan.id, phoneNumber: '0712345678' },
  })
  assert.equal(pay.status, 202, 'expired businesses must still be able to pay')

  // Logout remains usable while blocked.
  const logout = await api(base, 'POST', '/api/auth/logout', { token })
  assert.equal(logout.status, 200)
})

test('past-due access is blocked only for the matching business', async () => {
  const overdue = await register(base, { businessName: 'Overdue Business' })
  const active = await register(base, { businessName: 'Active Business' })
  db.prepare("UPDATE subscriptions SET status = 'past_due' WHERE business_id = ?")
    .run(overdue.business.id)

  const blocked = await api(base, 'GET', '/api/dashboard', { token: overdue.token })
  assert.equal(blocked.status, 403)
  assert.equal(blocked.data.code, 'SUBSCRIPTION_PAST_DUE')
  assert.equal(blocked.data.reason, 'PAYMENT_OVERDUE')
  assert.equal((await api(base, 'GET', '/api/dashboard', { token: active.token })).status, 200)
})

test('active subscriptions require valid start and end timestamps', async () => {
  const owner = await register(base, { businessName: 'Invalid Period Mart' })
  const now = new Date()
  db.prepare(`
    UPDATE subscriptions
    SET status = 'active', current_period_start = ?, current_period_end = NULL
    WHERE business_id = ?
  `).run(new Date(now.getTime() - 86400000).toISOString(), owner.business.id)

  let response = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(response.status, 403)
  assert.equal(response.data.code, 'SUBSCRIPTION_INVALID')

  db.prepare('UPDATE subscriptions SET current_period_start = NULL, current_period_end = ? WHERE business_id = ?')
    .run(new Date(now.getTime() + 86400000).toISOString(), owner.business.id)
  response = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(response.status, 403)
  assert.equal(response.data.reason, 'SUBSCRIPTION_INVALID')

  db.prepare('UPDATE subscriptions SET current_period_start = ?, current_period_end = NULL WHERE business_id = ?')
    .run(new Date(now.getTime() - 86400000).toISOString(), owner.business.id)
  response = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(response.status, 403)
  assert.equal(response.data.code, 'SUBSCRIPTION_INVALID')

  db.prepare('UPDATE subscriptions SET current_period_end = ? WHERE business_id = ?')
    .run('not-a-timestamp', owner.business.id)
  response = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(response.status, 403)
  assert.equal(response.data.reason, 'SUBSCRIPTION_INVALID')

  db.prepare('UPDATE subscriptions SET current_period_end = ? WHERE business_id = ?')
    .run(new Date(now.getTime() - 1000).toISOString(), owner.business.id)
  response = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(response.status, 403)
  assert.equal(response.data.code, 'SUBSCRIPTION_EXPIRED')
  assert.equal(response.data.reason, 'SUBSCRIPTION_EXPIRED')
})
