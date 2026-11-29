import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct } from './helpers.mjs'

const { base, server } = await startApp()
const { db } = await import('../server/db.js')
after(() => server.close())

const owner = await register(base, { businessName: 'Purchase Integrity Shop' })
const branchId = (await api(base, 'GET', '/api/bootstrap', { token: owner.token })).data.branches[0].id
const supplier = await api(base, 'POST', '/api/suppliers', {
  token: owner.token,
  body: { business_name: 'Integrity Supplier' },
})
assert.equal(supplier.status, 201)

async function newProduct(name, sku, costPrice = 0) {
  return createProduct(base, owner.token, {
    name,
    sku,
    cost_price: costPrice,
    selling_price: 50,
  })
}

async function createPurchase(items, reference, overrides = {}) {
  return api(base, 'POST', '/api/purchases', {
    token: owner.token,
    body: {
      branch_id: branchId,
      supplier_id: supplier.data.id,
      purchase_reference: reference,
      received_date: new Date().toISOString().slice(0, 10),
      items,
      ...overrides,
    },
  })
}

async function cancelPurchase(purchaseId, reason = 'Supplier return approved') {
  return api(base, 'POST', `/api/purchases/${purchaseId}/cancel`, {
    token: owner.token,
    body: { reason },
  })
}

async function getProduct(productId) {
  const products = (await api(base, 'GET', '/api/products', { token: owner.token })).data
  return products.find((product) => product.id === productId)
}

function getPurchase(purchaseId) {
  return db.prepare('SELECT * FROM purchases WHERE id = ? AND business_id = ?')
    .get(purchaseId, owner.business.id)
}

function getMovements(purchaseId, referenceType = 'purchase') {
  return db.prepare(`
    SELECT * FROM inventory_movements
    WHERE business_id = ? AND reference_type = ? AND reference_id = ?
    ORDER BY id
  `).all(owner.business.id, referenceType, purchaseId)
}

test('multi-product purchases cancel with traceable reversals and preserved history', async () => {
  const productA = await newProduct('Purchase A', 'PUR-A', 5)
  const productB = await newProduct('Purchase B', 'PUR-B', 7)
  const purchaseA = await createPurchase([
    { product_id: productA.id, quantity: 3, cost_price: 10 },
    { product_id: productB.id, quantity: 4, cost_price: 20 },
  ], 'PURCHASE-MULTI-A')
  assert.equal(purchaseA.status, 201, purchaseA.data?.error)
  const purchaseIdA = purchaseA.data.purchaseId

  assert.equal(Number(getPurchase(purchaseIdA).total_amount), 110)
  assert.equal(getPurchase(purchaseIdA).payment_status, 'unpaid')
  assert.equal(Number(getPurchase(purchaseIdA).amount_paid), 0)
  assert.equal(Number((await getProduct(productA.id)).stock_quantity), 3)
  assert.equal(Number((await getProduct(productB.id)).stock_quantity), 4)
  const detail = await api(base, 'GET', `/api/purchases/${purchaseIdA}`, { token: owner.token })
  assert.equal(detail.data.items.length, 2)
  assert.equal(getMovements(purchaseIdA).length, 2)
  const originalMovementIds = getMovements(purchaseIdA).map((movement) => movement.id)

  const purchaseB = await createPurchase([
    { product_id: productA.id, quantity: 1, cost_price: 12 },
  ], 'PURCHASE-MULTI-B')
  assert.equal(purchaseB.status, 201, purchaseB.data?.error)
  assert.equal(Number((await getProduct(productA.id)).cost_price), 12)

  const cancellation = await cancelPurchase(purchaseIdA, 'Wrong delivery')
  assert.equal(cancellation.status, 200, cancellation.data?.error)
  assert.equal(cancellation.data.reversalReference, `PUR-REV-${purchaseIdA}`)
  assert.equal(getPurchase(purchaseIdA).status, 'cancelled')
  assert.equal(Number(getPurchase(purchaseIdA).total_amount), 110)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM purchase_items WHERE purchase_id = ?')
    .get(purchaseIdA).count, 2)
  assert.equal(Number((await getProduct(productA.id)).stock_quantity), 1)
  assert.equal(Number((await getProduct(productB.id)).stock_quantity), 0)
  assert.equal(Number((await getProduct(productA.id)).cost_price), 12)
  assert.equal(Number((await getProduct(productB.id)).cost_price), 7)

  const reversalMovements = getMovements(purchaseIdA, 'purchase_reversal')
  assert.equal(reversalMovements.length, 2)
  assert.deepEqual(reversalMovements.map((movement) => movement.reversal_of_movement_id), originalMovementIds)
  assert.ok(reversalMovements.every((movement) => movement.movement_type === 'purchase_reversal'))
  assert.ok(reversalMovements.every((movement) =>
    Number(movement.previous_quantity) - Number(movement.new_quantity) === Number(movement.quantity)))
  assert.ok(reversalMovements.every((movement) => movement.notes.includes('Wrong delivery')))
  assert.ok(reversalMovements.every((movement) => movement.notes.includes('PURCHASE-MULTI-A')))

  const audit = db.prepare(`
    SELECT details FROM audit_logs
    WHERE business_id = ? AND action = 'purchase.cancel' AND entity_id = ?
  `).get(owner.business.id, purchaseIdA)
  const auditDetails = JSON.parse(audit.details)
  assert.equal(auditDetails.originalReference, 'PURCHASE-MULTI-A')
  assert.equal(auditDetails.reversalReference, `PUR-REV-${purchaseIdA}`)
  assert.equal(auditDetails.reason, 'Wrong delivery')
  assert.equal(typeof auditDetails.actorUserId, 'number')
  assert.equal(auditDetails.reversalItems.length, 2)

  const repeated = await cancelPurchase(purchaseIdA)
  assert.equal(repeated.status, 409)
  assert.equal(getMovements(purchaseIdA, 'purchase_reversal').length, 2)
  const storedDetail = await api(base, 'GET', `/api/purchases/${purchaseIdA}`, { token: owner.token })
  assert.equal(storedDetail.data.purchase.status, 'cancelled')
  assert.equal(storedDetail.data.reversals.length, 2)

  const report = await api(base, 'GET', '/api/reports?from=2000-01-01&to=2099-12-31', {
    token: owner.token,
  })
  assert.equal(Number(report.data.supplierSpend), 12)

  const cancelLatest = await cancelPurchase(purchaseB.data.purchaseId)
  assert.equal(cancelLatest.status, 200, cancelLatest.data?.error)
  assert.equal(Number((await getProduct(productA.id)).stock_quantity), 0)
  assert.equal(Number((await getProduct(productA.id)).cost_price), 5)
})

test('paid and partially paid purchases are protected from cancellation', async () => {
  const product = await newProduct('Protected purchase stock', 'PUR-PAID')
  const rejectedCreation = await createPurchase([
    { product_id: product.id, quantity: 1, cost_price: 10 },
  ], 'PURCHASE-FAKE-PAID', { payment_status: 'paid' })
  assert.equal(rejectedCreation.status, 400)
  assert.equal(Number((await getProduct(product.id)).stock_quantity), 0)

  const partial = await createPurchase([
    { product_id: product.id, quantity: 2, cost_price: 10 },
  ], 'PURCHASE-PARTIAL')
  assert.equal(partial.status, 201)
  db.prepare("UPDATE purchases SET payment_status = 'partial', amount_paid = 5 WHERE id = ?")
    .run(partial.data.purchaseId)
  const partialCancellation = await cancelPurchase(partial.data.purchaseId)
  assert.equal(partialCancellation.status, 409)
  assert.equal(getPurchase(partial.data.purchaseId).status, 'received')

  const paid = await createPurchase([
    { product_id: product.id, quantity: 2, cost_price: 10 },
  ], 'PURCHASE-PAID')
  assert.equal(paid.status, 201)
  db.prepare("UPDATE purchases SET payment_status = 'paid', amount_paid = total_amount WHERE id = ?")
    .run(paid.data.purchaseId)
  const paidCancellation = await cancelPurchase(paid.data.purchaseId)
  assert.equal(paidCancellation.status, 409)
  assert.equal(getPurchase(paid.data.purchaseId).status, 'received')
  assert.equal(getMovements(partial.data.purchaseId, 'purchase_reversal').length, 0)
  assert.equal(getMovements(paid.data.purchaseId, 'purchase_reversal').length, 0)
  assert.equal(Number((await getProduct(product.id)).stock_quantity), 4)
})

test('cancellation is blocked when legacy product cost history cannot be restored', async () => {
  const product = await newProduct('Legacy cost history item', 'PUR-LEGACY-COST', 11)
  const purchase = await createPurchase([
    { product_id: product.id, quantity: 1, cost_price: 15 },
  ], 'PURCHASE-LEGACY-COST')
  assert.equal(purchase.status, 201)
  db.prepare('UPDATE purchase_items SET previous_cost_price = NULL WHERE purchase_id = ?')
    .run(purchase.data.purchaseId)

  const response = await cancelPurchase(purchase.data.purchaseId, 'Legacy cost baseline unavailable')
  assert.equal(response.status, 409)
  assert.match(response.data.error, /legacy cost history is incomplete/i)
  assert.equal(getPurchase(purchase.data.purchaseId).status, 'received')
  assert.equal(Number((await getProduct(product.id)).stock_quantity), 1)
  assert.equal(getMovements(purchase.data.purchaseId, 'purchase_reversal').length, 0)
})

test('cancellation refuses stock that has been consumed and is tenant-scoped', async () => {
  const product = await newProduct('Consumed purchase stock', 'PUR-CONSUMED')
  const purchase = await createPurchase([
    { product_id: product.id, quantity: 5, cost_price: 8 },
  ], 'PURCHASE-CONSUMED')
  assert.equal(purchase.status, 201)
  const damaged = await api(base, 'POST', '/api/inventory/adjust', {
    token: owner.token,
    body: { productId: product.id, branchId, movementType: 'damaged', quantity: 4 },
  })
  assert.equal(damaged.status, 200)
  const beforeMovementCount = db.prepare(
    'SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ?'
  ).get(product.id).count

  db.prepare('UPDATE businesses SET allow_negative_stock = 1 WHERE id = ?').run(owner.business.id)
  let unavailable
  try {
    unavailable = await cancelPurchase(purchase.data.purchaseId)
  } finally {
    db.prepare('UPDATE businesses SET allow_negative_stock = 0 WHERE id = ?').run(owner.business.id)
  }
  assert.equal(unavailable.status, 409)
  assert.equal(getPurchase(purchase.data.purchaseId).status, 'received')
  assert.equal(Number((await getProduct(product.id)).stock_quantity), 1)
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM inventory_movements WHERE product_id = ?'
  ).get(product.id).count, beforeMovementCount)

  const foreignBusiness = await register(base, { businessName: 'Foreign Purchase Shop' })
  const foreignCancel = await api(base, 'POST', `/api/purchases/${purchase.data.purchaseId}/cancel`, {
    token: foreignBusiness.token,
    body: { reason: 'Unauthorised cancellation' },
  })
  assert.equal(foreignCancel.status, 404)
  assert.equal(getPurchase(purchase.data.purchaseId).status, 'received')
})

test('failed cancellation rolls back and concurrent cancellation reverses only once', async () => {
  const product = await newProduct('Rollback purchase stock', 'PUR-ROLLBACK')
  const purchase = await createPurchase([
    { product_id: product.id, quantity: 3, cost_price: 9 },
  ], 'PURCHASE-ROLLBACK')
  assert.equal(purchase.status, 201)
  const purchaseId = purchase.data.purchaseId
  const movementCount = db.prepare(
    'SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?'
  ).get(purchaseId).count

  db.exec(`
    CREATE TRIGGER test_fail_purchase_reversal
    BEFORE INSERT ON inventory_movements
    WHEN NEW.movement_type = 'purchase_reversal'
    BEGIN
      SELECT RAISE(ABORT, 'forced purchase reversal failure');
    END
  `)
  try {
    const failure = await cancelPurchase(purchaseId, 'Rollback test')
    assert.equal(failure.status, 400)
    assert.equal(getPurchase(purchaseId).status, 'received')
    assert.equal(Number((await getProduct(product.id)).stock_quantity), 3)
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS count FROM inventory_movements WHERE reference_id = ?'
    ).get(purchaseId).count, movementCount)
  } finally {
    db.exec('DROP TRIGGER test_fail_purchase_reversal')
  }

  const results = await Promise.all([
    cancelPurchase(purchaseId, 'Concurrent cancellation A'),
    cancelPurchase(purchaseId, 'Concurrent cancellation B'),
  ])
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409])
  assert.equal(getPurchase(purchaseId).status, 'cancelled')
  assert.equal(Number((await getProduct(product.id)).stock_quantity), 0)
  assert.equal(getMovements(purchaseId, 'purchase_reversal').length, 1)
})
