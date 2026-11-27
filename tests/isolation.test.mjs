// Cross-tenant isolation: one business must never read or mutate another's data.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

test('unauthenticated requests are rejected with 401', async () => {
  for (const p of ['/api/products', '/api/sales', '/api/dashboard', '/api/customers']) {
    const r = await api(base, 'GET', p)
    assert.equal(r.status, 401, `${p} must require authentication`)
  }
})

test('business B cannot see or mutate business A data', async () => {
  const a = await register(base, { businessName: 'Alpha Traders' })
  const b = await register(base, { businessName: 'Beta Traders' })

  const prod = await createProduct(base, a.token, { name: 'Alpha Secret Item', sku: 'ALPHA-001' })
  await setStock(base, a.token, prod.id, 10)

  // Reads are scoped
  const listB = await api(base, 'GET', '/api/products', { token: b.token })
  assert.equal(listB.status, 200)
  assert.ok(!listB.data.some((p) => p.id === prod.id), 'B must not see A products')
  const listA = await api(base, 'GET', '/api/products', { token: a.token })
  assert.ok(listA.data.some((p) => p.id === prod.id))

  // Mutations are scoped (row-level WHERE business_id → 404 for foreign ids)
  const upd = await api(base, 'PUT', `/api/products/${prod.id}`, {
    token: b.token,
    body: { name: 'Hijacked', sku: 'HACK-1', cost_price: 1, selling_price: 2 },
  })
  assert.equal(upd.status, 404)
  const arch = await api(base, 'POST', `/api/products/${prod.id}/archive`, { token: b.token })
  assert.equal(arch.status, 404)
  const adj = await api(base, 'POST', '/api/inventory/adjust', {
    token: b.token,
    body: { productId: prod.id, movementType: 'damaged', quantity: 5 },
  })
  assert.equal(adj.status, 400) // "Product not found" inside scoped lookup

  // Sales stay on each side
  const bootA = await api(base, 'GET', '/api/bootstrap', { token: a.token })
  const branchA = bootA.data.branches[0].id
  const sale = await api(base, 'POST', '/api/sales/checkout', {
    token: a.token,
    body: {
      branchId: branchA,
      items: [{ product_id: prod.id, quantity: 2, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 200 }],
      discountTotal: 0,
      idempotencyKey: 'iso-1',
    },
  })
  assert.equal(sale.status, 201)
  assert.equal((await api(base, 'GET', '/api/sales', { token: b.token })).data.length, 0)
  assert.equal((await api(base, 'GET', '/api/sales', { token: a.token })).data.length, 1)

  // Foreign customer ids are not repayable
  const cust = await api(base, 'POST', '/api/customers', { token: a.token, body: { name: 'Alpha Customer' } })
  assert.equal(cust.status, 201)
  const repay = await api(base, 'POST', `/api/customers/${cust.data.id}/repay`, {
    token: b.token,
    body: { amount: 5 },
  })
  assert.notEqual(repay.status, 200)
})

test('public stats endpoint serves live aggregates without auth', async () => {
  const r = await api(base, 'GET', '/api/stats')
  assert.equal(r.status, 200)
  for (const k of ['businesses', 'products', 'branches', 'sales30d', 'todaySales', 'lowStock']) {
    assert.equal(typeof r.data[k], 'number', `${k} must be a number`)
  }
  assert.ok('latestSale' in r.data, 'latestSale key present (number or null)')
  // Registration bumps the count — the figures are derived, never hardcoded
  const before = r.data.businesses
  await register(base, { businessName: 'Stats Bump Biz' })
  const r2 = await api(base, 'GET', '/api/stats')
  assert.equal(r2.data.businesses, before + 1, 'new business is reflected immediately')
})

test('bootstrap is token-scoped', async () => {
  const a = await register(base, { businessName: 'Scoped Biz A' })
  const b = await register(base, { businessName: 'Scoped Biz B' })
  const bootA = (await api(base, 'GET', '/api/bootstrap', { token: a.token })).data
  const bootB = (await api(base, 'GET', '/api/bootstrap', { token: b.token })).data
  assert.equal(bootA.business.name, 'Scoped Biz A')
  assert.equal(bootB.business.name, 'Scoped Biz B')
  assert.notEqual(bootA.business.id, bootB.business.id)
})
