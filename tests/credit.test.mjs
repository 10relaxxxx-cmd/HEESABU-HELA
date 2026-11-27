// Customer credit: checkout on credit increases the balance; repayments
// decrement it correctly and can never over-repay.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
after(() => server.close())

test('credit sale and repayment lifecycle', async () => {
  const owner = await register(base, { businessName: 'Credit Mart' })
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data
  const branchId = boot.branches[0].id
  const prod = await createProduct(base, owner.token, { name: 'Credit Item', sku: 'CRED-1', selling_price: 250 })
  await setStock(base, owner.token, prod.id, 10)

  const cust = await api(base, 'POST', '/api/customers', {
    token: owner.token,
    body: { name: 'Credit Customer', phone: '0722000111', credit_limit: 1000 },
  })
  assert.equal(cust.status, 201)
  const customerId = cust.data.id

  // Credit checkout: no payments → full amount becomes outstanding
  const sale = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      customerId,
      items: [{ product_id: prod.id, quantity: 2, discount_amount: 0 }],
      payments: [],
      discountTotal: 0,
      idempotencyKey: 'credit-1',
    },
  })
  assert.equal(sale.status, 201)

  let list = (await api(base, 'GET', '/api/customers', { token: owner.token })).data
  let customer = list.find((c) => c.id === customerId)
  assert.equal(Number(customer.outstanding_balance), 500, 'outstanding = 2 × 250')

  // Partial repayment
  const partial = await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount: 200, method: 'mpesa', reference: 'QPARTIAL01' },
  })
  assert.equal(partial.status, 200)
  list = (await api(base, 'GET', '/api/customers', { token: owner.token })).data
  customer = list.find((c) => c.id === customerId)
  assert.equal(Number(customer.outstanding_balance), 300)

  // Over-repayment is rejected and the balance is untouched
  const over = await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount: 5000, method: 'cash' },
  })
  assert.equal(over.status, 400)
  assert.match(over.data.error, /exceeds outstanding/i)
  list = (await api(base, 'GET', '/api/customers', { token: owner.token })).data
  assert.equal(Number(list.find((c) => c.id === customerId).outstanding_balance), 300)

  // Non-positive amounts rejected
  const bad = await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount: -50, method: 'cash' },
  })
  assert.equal(bad.status, 400)

  // Settle the remainder
  const settle = await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount: 300, method: 'cash' },
  })
  assert.equal(settle.status, 200)
  list = (await api(base, 'GET', '/api/customers', { token: owner.token })).data
  assert.equal(Number(list.find((c) => c.id === customerId).outstanding_balance), 0)
})
