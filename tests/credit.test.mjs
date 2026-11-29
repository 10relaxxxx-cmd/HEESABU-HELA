import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct, setStock } from './helpers.mjs'

const { base, server } = await startApp()
const { db } = await import('../server/db.js')
after(() => server.close())

const owner = await register(base, { businessName: 'Credit Mart' })
const branchId = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data.branches[0].id
const product = await createProduct(base, owner.token, {
  name: 'Credit Item',
  sku: 'CRED-1',
  selling_price: 250,
})
await setStock(base, owner.token, product.id, 100)

async function createCustomer(name, creditLimit = 100000) {
  const response = await api(base, 'POST', '/api/customers', {
    token: owner.token,
    body: { name, credit_limit: creditLimit },
  })
  assert.equal(response.status, 201)
  return response.data.id
}

async function createCreditSale(customerId, quantity, idempotencyKey) {
  const response = await api(base, 'POST', '/api/sales/checkout', {
    token: owner.token,
    body: {
      branchId,
      customerId,
      items: [{ product_id: product.id, quantity, discount_amount: 0 }],
      payments: [],
      discountTotal: 0,
      idempotencyKey,
    },
  })
  assert.equal(response.status, 201, response.data?.error)
  return response.data.saleId
}

async function repay(customerId, amount, idempotencyKey, overrides = {}) {
  return api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount, method: 'cash', idempotencyKey, ...overrides },
  })
}

async function getSale(saleId) {
  return (await api(base, 'GET', `/api/sales/${saleId}`, { token: owner.token })).data.sale
}

async function getCustomerBalance(customerId) {
  const rows = (await api(base, 'GET', '/api/customers', { token: owner.token })).data
  return Number(rows.find((customer) => customer.id === customerId).outstanding_balance)
}

test('repayments update sale balances and are idempotent', async () => {
  const customerId = await createCustomer('Single sale customer')
  const saleId = await createCreditSale(customerId, 2, 'single-credit-sale')

  const partial = await repay(customerId, 200, 'partial-repayment', {
    method: 'mpesa',
    reference: 'QPARTIAL01',
  })
  assert.equal(partial.status, 200)
  assert.equal(partial.data.allocations.length, 1)
  assert.equal(partial.data.allocations[0].saleId, saleId)
  assert.equal(Number(partial.data.allocations[0].amount), 200)
  assert.equal(Number((await getSale(saleId)).amount_paid), 200)
  assert.equal(Number((await getSale(saleId)).outstanding_balance), 300)
  assert.equal((await getSale(saleId)).payment_status, 'partial')
  assert.equal(await getCustomerBalance(customerId), 300)

  const duplicate = await repay(customerId, 200, 'partial-repayment', {
    method: 'mpesa',
    reference: 'QPARTIAL01',
  })
  assert.equal(duplicate.status, 200)
  assert.equal(duplicate.data.deduplicated, true)
  assert.equal(duplicate.data.paymentId, partial.data.paymentId)
  assert.equal(await getCustomerBalance(customerId), 300)
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM customer_payments WHERE idempotency_key = ?'
  ).get('partial-repayment').count, 1)

  const conflictingDuplicate = await repay(customerId, 201, 'partial-repayment')
  assert.equal(conflictingDuplicate.status, 409)

  const overpayment = await repay(customerId, 301, 'overpayment')
  assert.equal(overpayment.status, 400)
  assert.match(overpayment.data.error, /exceeds outstanding/i)
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM customer_payments WHERE idempotency_key = ?'
  ).get('overpayment').count, 0)
  assert.equal((await repay(customerId, 0, 'zero-repayment')).status, 400)
  assert.equal((await repay(customerId, -1, 'negative-repayment')).status, 400)
  assert.equal((await repay(customerId, '20', 'malformed-repayment')).status, 400)
  assert.equal((await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: owner.token,
    body: { amount: 10 },
  })).status, 400)

  const settled = await repay(customerId, 300, 'settle-repayment')
  assert.equal(settled.status, 200)
  const sale = await getSale(saleId)
  assert.equal(Number(sale.outstanding_balance), 0)
  assert.equal(Number(sale.amount_paid), Number(sale.total))
  assert.equal(sale.payment_status, 'paid')
  assert.equal(await getCustomerBalance(customerId), 0)
  assert.equal((await api(base, 'DELETE', `/api/customers/${customerId}`, {
    token: owner.token,
  })).status, 409)

  const paymentTotal = db.prepare(`
    SELECT SUM(amount) AS total FROM customer_payment_allocations
    WHERE business_id = ? AND customer_id = ?
  `).get(owner.business.id, customerId).total
  assert.equal(Number(paymentTotal), 500)
})

test('repayment allocates oldest outstanding sales first and spans sales', async () => {
  const customerId = await createCustomer('Multiple sale customer')
  const oldestSaleId = await createCreditSale(customerId, 1, 'oldest-credit-sale')
  const nextSaleId = await createCreditSale(customerId, 1, 'next-credit-sale')

  const acrossSales = await repay(customerId, 300, 'multi-sale-repayment')
  assert.equal(acrossSales.status, 200)
  assert.deepEqual(acrossSales.data.allocations.map((allocation) => [
    allocation.saleId,
    Number(allocation.amount),
  ]), [
    [oldestSaleId, 250],
    [nextSaleId, 50],
  ])
  assert.equal(Number((await getSale(oldestSaleId)).outstanding_balance), 0)
  assert.equal((await getSale(oldestSaleId)).payment_status, 'paid')
  assert.equal(Number((await getSale(nextSaleId)).outstanding_balance), 200)
  assert.equal((await getSale(nextSaleId)).payment_status, 'partial')
  assert.equal(await getCustomerBalance(customerId), 200)

  const secondPayment = await repay(customerId, 200, 'second-multi-sale-payment')
  assert.equal(secondPayment.status, 200)
  assert.equal(secondPayment.data.allocations.length, 1)
  assert.equal(secondPayment.data.allocations[0].saleId, nextSaleId)
  assert.equal(Number((await getSale(nextSaleId)).outstanding_balance), 0)
  assert.equal(await getCustomerBalance(customerId), 0)
})

test('repayment preserves and allocates an existing opening balance', async () => {
  const customerId = await createCustomer('Opening balance customer')
  const opening = db.prepare(`
    INSERT INTO customer_opening_balances
      (business_id, customer_id, original_balance, remaining_balance)
    VALUES (?, ?, ?, ?)
  `).run(owner.business.id, customerId, 75, 75)
  db.prepare('UPDATE customers SET outstanding_balance = 75 WHERE id = ?').run(customerId)

  const repayment = await repay(customerId, 75, 'opening-balance-repayment')
  assert.equal(repayment.status, 200)
  assert.equal(repayment.data.allocations.length, 1)
  assert.equal(repayment.data.allocations[0].openingBalanceId, Number(opening.lastInsertRowid))
  assert.equal(repayment.data.allocations[0].saleId, null)
  assert.equal(Number(repayment.data.allocations[0].amount), 75)
  assert.equal(await getCustomerBalance(customerId), 0)
  assert.equal(Number(db.prepare(
    'SELECT remaining_balance FROM customer_opening_balances WHERE id = ?'
  ).get(opening.lastInsertRowid).remaining_balance), 0)
})

test('repayment is tenant-scoped and failed allocations roll back all changes', async () => {
  const customerId = await createCustomer('Tenant scoped customer')
  const saleId = await createCreditSale(customerId, 1, 'tenant-scoped-sale')
  const otherBusiness = await register(base, { businessName: 'Other Credit Mart' })

  const foreignRepayment = await api(base, 'POST', `/api/customers/${customerId}/repay`, {
    token: otherBusiness.token,
    body: { amount: 50, method: 'cash', idempotencyKey: 'foreign-credit-payment' },
  })
  assert.equal(foreignRepayment.status, 404)
  assert.equal(await getCustomerBalance(customerId), 250)

  const allocationCount = db.prepare(
    'SELECT COUNT(*) AS count FROM customer_payment_allocations WHERE customer_id = ?'
  ).get(customerId).count
  db.exec(`
    CREATE TRIGGER test_fail_customer_repayment
    BEFORE INSERT ON customer_payment_allocations
    BEGIN
      SELECT RAISE(ABORT, 'forced allocation failure');
    END
  `)
  try {
    const failed = await repay(customerId, 100, 'rollback-repayment')
    assert.equal(failed.status, 400)
    assert.equal(await getCustomerBalance(customerId), 250)
    assert.equal(Number((await getSale(saleId)).outstanding_balance), 250)
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS count FROM customer_payments WHERE idempotency_key = ?'
    ).get('rollback-repayment').count, 0)
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS count FROM customer_payment_allocations WHERE customer_id = ?'
    ).get(customerId).count, allocationCount)
  } finally {
    db.exec('DROP TRIGGER test_fail_customer_repayment')
  }
})

test('concurrent repayments cannot over-allocate a customer balance', async () => {
  const customerId = await createCustomer('Concurrent repayment customer')
  const saleId = await createCreditSale(customerId, 2, 'concurrent-credit-sale')

  const results = await Promise.all([
    repay(customerId, 300, 'concurrent-payment-a'),
    repay(customerId, 300, 'concurrent-payment-b'),
  ])
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 400])
  assert.equal(await getCustomerBalance(customerId), 200)
  assert.equal(Number((await getSale(saleId)).outstanding_balance), 200)
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM customer_payments
    WHERE customer_id = ? AND idempotency_key IN ('concurrent-payment-a', 'concurrent-payment-b')
  `).get(customerId).count, 1)
})
