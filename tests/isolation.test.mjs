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
    body: { amount: 5, idempotencyKey: 'foreign-repayment' },
  })
  assert.equal(repay.status, 404)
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

test('checkout and inventory reject foreign branch and customer ids', async () => {
  const a = await register(base, { businessName: 'Ownership A' })
  const b = await register(base, { businessName: 'Ownership B' })
  const branchA = (await api(base, 'GET', '/api/bootstrap', { token: a.token })).data.branches[0].id
  const branchB = (await api(base, 'GET', '/api/bootstrap', { token: b.token })).data.branches[0].id
  const product = await createProduct(base, a.token, { name: 'Owned stock', sku: 'OWNED-1', selling_price: 10 })
  await setStock(base, a.token, product.id, 5)
  const customerB = await api(base, 'POST', '/api/customers', { token: b.token, body: { name: 'Other tenant' } })

  const foreignBranchAdjustment = await api(base, 'POST', '/api/inventory/adjust', {
    token: a.token,
    body: { branchId: branchB, productId: product.id, movementType: 'initial', quantity: 1 },
  })
  assert.equal(foreignBranchAdjustment.status, 400)

  const foreignBranchSale = await api(base, 'POST', '/api/sales/checkout', {
    token: a.token,
    body: {
      branchId: branchB,
      items: [{ product_id: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10 }],
      idempotencyKey: 'foreign-branch',
    },
  })
  assert.equal(foreignBranchSale.status, 400)

  const foreignCustomerSale = await api(base, 'POST', '/api/sales/checkout', {
    token: a.token,
    body: {
      branchId: branchA,
      customerId: customerB.data.id,
      items: [{ product_id: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10 }],
      idempotencyKey: 'foreign-customer',
    },
  })
  assert.equal(foreignCustomerSale.status, 400)

  const products = await api(base, 'GET', '/api/products', { token: a.token })
  assert.equal(Number(products.data.find((item) => item.id === product.id).stock_quantity), 5)
})

test('update responses remain tenant-scoped', async () => {
  const a = await register(base, { businessName: 'Scoped Update A' })
  const b = await register(base, { businessName: 'Scoped Update B' })
  const branchA = (await api(base, 'GET', '/api/bootstrap', { token: a.token })).data.branches[0]
  const customerA = await api(base, 'POST', '/api/customers', { token: a.token, body: { name: 'A customer' } })
  const supplierA = await api(base, 'POST', '/api/suppliers', { token: a.token, body: { business_name: 'A supplier' } })

  const customerUpdate = await api(base, 'PUT', `/api/customers/${customerA.data.id}`, {
    token: b.token,
    body: { name: 'attempted disclosure' },
  })
  const supplierUpdate = await api(base, 'PUT', `/api/suppliers/${supplierA.data.id}`, {
    token: b.token,
    body: { business_name: 'attempted disclosure' },
  })
  const branchUpdate = await api(base, 'PUT', `/api/branches/${branchA.id}`, {
    token: b.token,
    body: { name: 'attempted disclosure' },
  })

  assert.equal(customerUpdate.status, 404)
  assert.equal(supplierUpdate.status, 404)
  assert.equal(branchUpdate.status, 404)
})

test('sale idempotency lookup never returns another business sale', async () => {
  const a = await register(base, { businessName: 'Idempotency A' })
  const b = await register(base, { businessName: 'Idempotency B' })
  const branchA = (await api(base, 'GET', '/api/bootstrap', { token: a.token })).data.branches[0].id
  const branchB = (await api(base, 'GET', '/api/bootstrap', { token: b.token })).data.branches[0].id
  const productA = await createProduct(base, a.token, { name: 'A item', sku: 'IDEM-A', selling_price: 10 })
  const productB = await createProduct(base, b.token, { name: 'B item', sku: 'IDEM-B', selling_price: 10 })
  await setStock(base, a.token, productA.id, 2)
  await setStock(base, b.token, productB.id, 2)

  const saleA = await api(base, 'POST', '/api/sales/checkout', {
    token: a.token,
    body: {
      branchId: branchA,
      items: [{ product_id: productA.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10 }],
      idempotencyKey: 'same-tenant-key',
    },
  })
  assert.equal(saleA.status, 201)

  const saleB = await api(base, 'POST', '/api/sales/checkout', {
    token: b.token,
    body: {
      branchId: branchB,
      items: [{ product_id: productB.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10 }],
      idempotencyKey: 'same-tenant-key',
    },
  })
  assert.equal(saleB.status, 400)
  assert.notEqual(saleB.data?.saleId, saleA.data.saleId)
})
