// Checkout: idempotent financial operations + inventory atomicity.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

async function checkoutFixture({ price = 100, stock = 20 } = {}) {
  const owner = await register(base, { businessName: 'Checkout Integrity Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const product = await createProduct(base, owner.token, {
    name: 'Checkout Product',
    sku: `CHK-${Math.random().toString(16).slice(2, 8)}`,
    selling_price: price,
    tax_rate: 0,
  })
  await setStock(base, owner.token, product.id, stock)
  return { token: owner.token, branchId: boot.branches[0].id, product }
}

async function createCustomer(token, creditLimit = 0, businessName = 'Credit Customer') {
  const response = await api(base, 'POST', '/api/customers', {
    token,
    body: { name: businessName, credit_limit: creditLimit },
  })
  assert.equal(response.status, 201)
  return response.data
}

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
  const customer = await createCustomer(owner.token, 1000)

  // Client-supplied totals are ignored; the actual balance is treated as credit.
  const r = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      customerId: customer.id,
      branchId,
      subtotal: 1,
      total: 1,
      items: [{ product_id: prod.id, quantity: 2, discount_amount: 0 }],
      payments: [{ method: 'cash', amount: 1 }],
      discountTotal: 0,
      idempotencyKey: 'trust-1',
    },
  })
  assert.equal(r.status, 201)
  const saleId = r.data.saleId

  const detail = await api(base, 'GET', `/api/sales/${saleId}`, { token: owner.token })
  assert.equal(Number(detail.data.sale.total), 500, 'stored total comes from server prices')
  assert.equal(Number(detail.data.sale.outstanding_balance), 499, 'credit uses the recomputed total')

  // Existing order-discount behavior clamps the discount to the subtotal.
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
  assert.equal(r2.status, 201)
  const products = await api(base, 'GET', '/api/products', { token: owner.token })
  const p = products.data.find((x) => x.id === prod.id)
  assert.equal(Number(p.stock_quantity), 1, 'stock is decremented for each successful sale only')
})

test('fully paid card sale is accepted and payment status is server-derived', async () => {
  const fixture = await checkoutFixture()
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [{ method: 'card', amount: 100 }],
      payment_status: 'paid',
      idempotencyKey: 'fully-paid-card',
    },
  })
  assert.equal(response.status, 201)
  const detail = await api(base, 'GET', `/api/sales/${response.data.saleId}`, { token: fixture.token })
  assert.equal(detail.data.sale.payment_status, 'paid')
  assert.equal(Number(detail.data.sale.outstanding_balance), 0)
})

test('partial credit sale requires a customer and allows exposure exactly at the credit limit', async () => {
  const fixture = await checkoutFixture()
  const customer = await createCustomer(fixture.token, 60)
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 40 }],
      idempotencyKey: 'partial-credit-limit',
    },
  })
  assert.equal(response.status, 201)
  const detail = await api(base, 'GET', `/api/sales/${response.data.saleId}`, { token: fixture.token })
  assert.equal(detail.data.sale.payment_status, 'partial')
  assert.equal(Number(detail.data.sale.amount_paid), 40)
  assert.equal(Number(detail.data.sale.outstanding_balance), 60)
  const customers = await api(base, 'GET', '/api/customers', { token: fixture.token })
  assert.equal(Number(customers.data[0].outstanding_balance), 60)
})

test('unpaid credit sale is accepted only for an existing customer within limit', async () => {
  const fixture = await checkoutFixture()
  const customer = await createCustomer(fixture.token, 100)
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [],
      idempotencyKey: 'unpaid-credit-limit',
    },
  })
  assert.equal(response.status, 201)
  const detail = await api(base, 'GET', `/api/sales/${response.data.saleId}`, { token: fixture.token })
  assert.equal(detail.data.sale.payment_status, 'unpaid')
  assert.equal(Number(detail.data.sale.outstanding_balance), 100)
})

test('partial and unpaid sales without a customer are rejected without changing stock', async () => {
  const fixture = await checkoutFixture()
  for (const [payments, key] of [
    [[{ method: 'cash', amount: 40 }], 'no-customer-partial'],
    [[], 'no-customer-unpaid'],
  ]) {
    const response = await api(base, 'POST', '/api/sales/checkout', {
      token: fixture.token,
      body: {
        branchId: fixture.branchId,
        items: [{ product_id: fixture.product.id, quantity: 1 }],
        payments,
        idempotencyKey: key,
      },
    })
    assert.equal(response.status, 400)
    assert.match(response.data.error, /customer is required/i)
  }
  const products = await api(base, 'GET', '/api/products', { token: fixture.token })
  assert.equal(Number(products.data[0].stock_quantity), 20)
  assert.equal((await api(base, 'GET', '/api/sales', { token: fixture.token })).data.length, 0)
})

test('foreign-business customer cannot receive a credit sale', async () => {
  const fixture = await checkoutFixture()
  const other = await register(base, { businessName: 'Other Checkout Business' })
  const foreignCustomer = await createCustomer(other.token, 1000, 'Foreign Customer')
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: foreignCustomer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [],
      idempotencyKey: 'foreign-credit-customer',
    },
  })
  assert.equal(response.status, 400)
  assert.match(response.data.error, /customer not found/i)
  const products = await api(base, 'GET', '/api/products', { token: fixture.token })
  assert.equal(Number(products.data[0].stock_quantity), 20)
})

test('underpayment without credit authorization is rejected and leaves financial state unchanged', async () => {
  const fixture = await checkoutFixture()
  const customer = await createCustomer(fixture.token, 0)
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 10 }],
      idempotencyKey: 'credit-limit-failure',
    },
  })
  assert.equal(response.status, 400)
  assert.match(response.data.error, /credit limit exceeded/i)
  const products = await api(base, 'GET', '/api/products', { token: fixture.token })
  assert.equal(Number(products.data[0].stock_quantity), 20)
  const customers = await api(base, 'GET', '/api/customers', { token: fixture.token })
  assert.equal(Number(customers.data[0].outstanding_balance), 0)
  assert.equal((await api(base, 'GET', '/api/sales', { token: fixture.token })).data.length, 0)
})

test('proposed credit is checked against existing customer exposure', async () => {
  const fixture = await checkoutFixture()
  const customer = await createCustomer(fixture.token, 150)
  const first = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [],
      idempotencyKey: 'existing-credit-exposure',
    },
  })
  assert.equal(first.status, 201)

  const second = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [],
      idempotencyKey: 'exposure-over-limit',
    },
  })
  assert.equal(second.status, 400)
  assert.match(second.data.error, /credit limit exceeded/i)
  const customers = await api(base, 'GET', '/api/customers', { token: fixture.token })
  assert.equal(Number(customers.data[0].outstanding_balance), 100)
  const products = await api(base, 'GET', '/api/products', { token: fixture.token })
  assert.equal(Number(products.data[0].stock_quantity), 19)
  assert.equal((await api(base, 'GET', '/api/sales', { token: fixture.token })).data.length, 1)
})

test('negative or malformed payment amounts and inconsistent payment statuses are rejected', async () => {
  const fixture = await checkoutFixture()
  for (const [payment, key] of [
    [{ method: 'cash', amount: -1 }, 'negative-payment'],
    [{ method: 'cash', amount: '100' }, 'string-payment'],
  ]) {
    const response = await api(base, 'POST', '/api/sales/checkout', {
      token: fixture.token,
      body: {
        branchId: fixture.branchId,
        items: [{ product_id: fixture.product.id, quantity: 1 }],
        payments: [payment],
        idempotencyKey: key,
      },
    })
    assert.equal(response.status, 400)
  }
  const inconsistent = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 100 }],
      payment_status: 'unpaid',
      idempotencyKey: 'inconsistent-payment-status',
    },
  })
  assert.equal(inconsistent.status, 400)
})

test('item and order discounts are applied once and stored line totals reconcile to the sale', async () => {
  const fixture = await checkoutFixture()
  const product = await api(base, 'PUT', `/api/products/${fixture.product.id}`, {
    token: fixture.token,
    body: { tax_rate: 10 },
  })
  assert.equal(product.status, 200)
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      items: [{ product_id: fixture.product.id, quantity: 1, discount_amount: 10 }],
      payments: [{ method: 'cash', amount: 90 }],
      discountTotal: 10,
      idempotencyKey: 'discount-reconciliation',
    },
  })
  assert.equal(response.status, 201)
  const detail = await api(base, 'GET', `/api/sales/${response.data.saleId}`, { token: fixture.token })
  const sale = detail.data.sale
  const lineTotalWithTax = detail.data.items.reduce(
    (sum, line) => sum + Number(line.line_total) + Number(line.tax_amount),
    0,
  )
  assert.equal(Number(sale.subtotal), 100)
  assert.equal(Number(sale.discount_amount), 20)
  assert.equal(Number(sale.tax_amount), 10)
  assert.equal(Number(sale.total), 90)
  assert.equal(Number(detail.data.items[0].discount_amount), 20)
  assert.equal(Number(detail.data.items[0].line_total), 80)
  assert.equal(lineTotalWithTax, Number(sale.total))
})

test('concurrent credit checkouts cannot exceed the customer credit limit', async () => {
  const fixture = await checkoutFixture({ price: 100 })
  const customer = await createCustomer(fixture.token, 100)
  const makeCheckout = (key) => api(base, 'POST', '/api/sales/checkout', {
    token: fixture.token,
    body: {
      branchId: fixture.branchId,
      customerId: customer.id,
      items: [{ product_id: fixture.product.id, quantity: 1 }],
      payments: [],
      idempotencyKey: key,
    },
  })
  const results = await Promise.all([
    makeCheckout('concurrent-credit-a'),
    makeCheckout('concurrent-credit-b'),
  ])
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 400])
  const customers = await api(base, 'GET', '/api/customers', { token: fixture.token })
  assert.equal(Number(customers.data[0].outstanding_balance), 100)
  const products = await api(base, 'GET', '/api/products', { token: fixture.token })
  assert.equal(Number(products.data[0].stock_quantity), 19)
})
