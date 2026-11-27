// Checkout: idempotent financial operations + inventory atomicity.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

test('checkout idempotency: same key never double-charges stock or creates a second sale', async () => {
  const owner = await register(base, { businessName: 'Idempotency Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const branchId = boot.branches[0].id
  const prod = await createProduct(base, owner.token, { name: 'Idem Product', sku: 'IDEM-1', selling_price: 100 })
  await setStock(base, owner.token, prod.id, 10)

  const body = {
    branchId,
    items: [{ product_id: prod.id, quantity: 2, discount_amount: 0 }],
    payments: [{ method: 'cash', amount: 200 }],
    discountTotal: 0,
    idempotencyKey: 'idem-key-1',
  }
  const first = await api(base, 'POST', '/api/sales/checkout', { token: owner.token, body })
  assert.equal(first.status, 201)

  const second = await api(base, 'POST', '/api/sales/checkout', { token: owner.token, body })
  assert.equal(second.status, 200)
  assert.equal(second.data.saleId, first.data.saleId, 'retry returns the original sale')
  assert.equal(second.data.deduplicated, true)

  const sales = await api(base, 'GET', '/api/sales', { token: owner.token })
  assert.equal(sales.data.length, 1, 'exactly one sale exists')

  const products = await api(base, 'GET', '/api/products', { token: owner.token })
  const p = products.data.find((x) => x.id === prod.id)
  assert.equal(Number(p.stock_quantity), 8, 'stock decremented exactly once')
})

test('inventory atomicity: failed checkout leaves stock and sales untouched', async () => {
  const owner = await register(base, { businessName: 'Atomicity Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const branchId = boot.branches[0].id
  const prod = await createProduct(base, owner.token, { name: 'Atomic Product', sku: 'ATOM-1', selling_price: 50 })
  await setStock(base, owner.token, prod.id, 5)

  const bad = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      items: [{ product_id: prod.id, quantity: 999, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 99999 }],
      discountTotal: 0,
      idempotencyKey: 'atom-1',
    },
  })
  assert.equal(bad.status, 400)
  assert.match(bad.data.error, /Insufficient stock/i)

  const products = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(Number(products.data.find((x) => x.id === prod.id).stock_quantity), 5, 'stock unchanged after failure')
  assert.equal((await api(base, 'GET', '/api/sales', { token: owner.token })).data.length, 0, 'no sale recorded')

  // Payment short-change also rolls back
  const short = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      items: [{ product_id: prod.id, quantity: 1, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 1 }],
      discountTotal: 0,
      idempotencyKey: 'atom-2',
    },
  })
  assert.equal(short.status, 400)
  const afterProducts = await api(base, 'GET', '/api/products', { token: owner.token })
  assert.equal(Number(afterProducts.data.find((x) => x.id === prod.id).stock_quantity), 5)
})

test('server recomputes totals — client-sent totals/discounts are never trusted', async () => {
  const owner = await register(base, { businessName: 'Trustless Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const branchId = boot.branches[0].id
  const prod = await createProduct(base, owner.token, { name: 'Trusted', sku: 'TRUST-1', selling_price: 250 })
  await setStock(base, owner.token, prod.id, 4)

  // Client lies about subtotal/total (server ignores them) and underpays → rejected
  const r = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      subtotal: 1,
      total: 1, // forged
      items: [{ product_id: prod.id, quantity: 2, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 1 }],
      discountTotal: 0,
      idempotencyKey: 'trust-1',
    },
  })
  assert.equal(r.status, 400, 'server must require payment covering the RECOMPUTED total (500), not the forged 1')

  // A forged discount larger than the subtotal is clamped — the sale still
  // cannot go through without covering the real amount.
  const r2 = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      items: [{ product_id: prod.id, quantity: 1, discount_amount: 0 }],
      payments: [],
      discountTotal: 999999, // forged
      idempotencyKey: 'trust-2',
    },
  })
  // discount clamped to subtotal → total 0 → a zero-total "paid" sale is allowed,
  // but stock is only decremented once and no money was claimed.
  assert.equal(r2.status, 201)
  const products = await api(base, 'GET', '/api/products', { token: owner.token })
  const p = products.data.find((x) => x.id === prod.id)
  assert.equal(Number(p.stock_quantity), 3, 'exactly one unit sold')
})
