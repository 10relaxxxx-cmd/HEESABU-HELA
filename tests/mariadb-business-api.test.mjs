import assert from 'node:assert/strict'
import express from 'express'
import test from 'node:test'
import { createMariaDbBusinessRouter } from '../server/mariadb/business-api.js'

async function startBusinessApi(database, { businessId = 42, role = 'owner' } = {}) {
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.session = { business_id: businessId, user_id: 7 }
    req.role = role
    next()
  })
  app.use(createMariaDbBusinessRouter({
    database,
    deliverSupportEmail: async () => 'not_configured',
    supportEmail: null,
  }))
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: 'Internal server error' })
  })
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return {
    base,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  }
}

function fakeDatabase({ select = async () => [], execute = async () => ({ insertId: 1, affectedRows: 1 }) } = {}) {
  const state = { commits: 0, rollbacks: 0, queries: [] }
  const database = {
    state,
    async select(sql, values = []) {
      state.queries.push({ sql, values })
      return select(sql, values)
    },
    async execute(sql, values = []) {
      state.queries.push({ sql, values })
      return execute(sql, values)
    },
    async transaction(operation) {
      try {
        const result = await operation(database)
        state.commits += 1
        return result
      } catch (error) {
        state.rollbacks += 1
        throw error
      }
    },
  }
  return database
}

async function request(base, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('mocked MariaDB API scopes product reads to the authenticated business', async (t) => {
  const database = fakeDatabase({
    select: async () => [{ id: 1, business_id: 42, name: 'Tea', is_active: 1 }],
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/products')

  assert.equal(response.status, 200)
  assert.deepEqual(database.state.queries[0].values, [42])
  assert.match(database.state.queries[0].sql, /business_id = \?/)
})

test('mocked MariaDB API applies role restrictions before mutating data', async (t) => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database, { role: 'cashier' })
  t.after(server.close)

  const response = await request(server.base, '/api/purchases', {
    method: 'POST',
    body: { purchase_reference: 'PO-1', items: [{ product_id: 1, quantity: 1, cost_price: 10 }] },
  })

  assert.equal(response.status, 403)
  assert.equal(database.state.queries.length, 0)
})

test('public homepage stats exclude a Google onboarding business until it has a session', async (t) => {
  const database = fakeDatabase({
    select: async (sql) => {
      if (sql.includes('FROM sales') && sql.includes('LIMIT 1')) return []
      if (sql.includes('SUM(total)')) return [{ s: 0 }]
      return [{ c: 0 }]
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/stats')

  assert.equal(response.status, 200)
  assert.equal(response.body.businesses, 0)
  assert.equal(response.body.branches, 0)
  assert.ok(database.state.queries.some(({ sql }) =>
    sql.includes('COUNT(DISTINCT business_id) AS c FROM sessions')
  ))
  for (const { sql } of database.state.queries.filter(({ sql }) =>
    /FROM (products|branches|sales)/.test(sql)
  )) {
    assert.match(sql, /business_id IN\s*\(SELECT DISTINCT business_id FROM sessions/)
  }
})

test('mocked MariaDB API rolls back checkout when a product is outside the business', async (t) => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/sales/checkout', {
    method: 'POST',
    body: { items: [{ product_id: 99, quantity: 1 }], payments: [] },
  })

  assert.equal(response.status, 400)
  assert.match(response.body.error, /Product not found/)
  assert.equal(database.state.commits, 0)
  assert.equal(database.state.rollbacks, 1)
  assert.deepEqual(database.state.queries.find(({ sql }) => /FROM products/.test(sql)).values, [99, 42])
})

test('mocked MariaDB API preserves frontend stock adjustment movement types atomically', async (t) => {
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM products/.test(sql)) return [{ id: 3, business_id: 42, stock_quantity: '10', name: 'Tea' }]
      if (/allow_negative_stock/.test(sql)) return [{ allow_negative_stock: 0 }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/inventory/adjust', {
    method: 'POST',
    body: { productId: 3, movementType: 'initial', quantity: 2 },
  })

  assert.equal(response.status, 200)
  assert.equal(response.body.newQuantity, 12)
  assert.equal(database.state.commits, 1)
  assert.equal(database.state.rollbacks, 0)
  assert.ok(database.state.queries.some(({ sql }) => /INSERT INTO inventory_movements/.test(sql)))
})

test('mocked MariaDB API rejects malformed movement filters instead of broadening the query', async (t) => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/inventory/movements?productId=not-an-id')

  assert.equal(response.status, 400)
  assert.equal(database.state.queries.length, 0)
})

test('mocked MariaDB API scopes sale detail lookups to the authenticated business', async (t) => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/sales/99')

  assert.equal(response.status, 404)
  assert.deepEqual(database.state.queries[0].values, [99, 42])
  assert.match(database.state.queries[0].sql, /id = \? AND business_id = \?/)
})

test('mocked MariaDB checkout calculates sale total from database pricing', async (t) => {
  const product = {
    id: 3, business_id: 42, name: 'Tea', selling_price: '100.00', cost_price: '60.00',
    tax_rate: '0.00', stock_quantity: '5',
  }
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM products/.test(sql)) return [product]
      if (/allow_negative_stock/.test(sql)) return [{ allow_negative_stock: 0 }]
      if (/COUNT\(\*\) AS c FROM sales/.test(sql)) return [{ c: 0 }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/sales/checkout', {
    method: 'POST',
    body: {
      items: [{ product_id: 3, quantity: 1 }],
      payments: [{ method: 'cash', amount: 100 }],
      total: 0.01,
    },
  })

  const saleInsert = database.state.queries.find(({ sql }) => /INSERT INTO sales/.test(sql))
  assert.equal(response.status, 201, JSON.stringify(response.body))
  assert.equal(response.body.saleId, 1)
  assert.equal(saleInsert.values[7], '100')
  assert.equal(saleInsert.values[9], '0')
  assert.equal(database.state.commits, 1)
})

test('mocked MariaDB checkout calculates fractional prices and tax with fixed-point arithmetic', async (t) => {
  const product = {
    id: 3, business_id: 42, name: 'Tea', selling_price: '0.10', cost_price: '0.03',
    tax_rate: '16.00', stock_quantity: '5',
  }
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM products/.test(sql)) return [product]
      if (/allow_negative_stock/.test(sql)) return [{ allow_negative_stock: 0 }]
      if (/COUNT\(\*\) AS c FROM sales/.test(sql)) return [{ c: 0 }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/sales/checkout', {
    method: 'POST',
    body: {
      items: [{ product_id: 3, quantity: 3 }],
      payments: [{ method: 'cash', amount: 0.338 }],
      discountTotal: 0.01,
    },
  })

  const saleInsert = database.state.queries.find(({ sql }) => /INSERT INTO sales/.test(sql))
  assert.equal(response.status, 201, JSON.stringify(response.body))
  assert.deepEqual(saleInsert.values.slice(4, 10), ['0.3', '0.01', '0.048', '0.338', '0.338', '0'])
  assert.equal(database.state.commits, 1)
})

test('mocked MariaDB purchase receipt records calculated total and inventory in one transaction', async (t) => {
  const product = {
    id: 3, business_id: 42, name: 'Tea', cost_price: '50.00', stock_quantity: '5',
  }
  const database = fakeDatabase({
    select: async (sql) => {
      if (/SELECT id, cost_price FROM products/.test(sql)) return [{ id: 3, cost_price: '50.00' }]
      if (/FROM products/.test(sql)) return [product]
      if (/allow_negative_stock/.test(sql)) return [{ allow_negative_stock: 0 }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/purchases', {
    method: 'POST',
    body: {
      purchase_reference: 'PO-TEST-1',
      items: [{ product_id: 3, quantity: 2, cost_price: 40 }],
    },
  })

  const purchaseInsert = database.state.queries.find(({ sql }) => /INSERT INTO purchases/.test(sql))
  const itemInsert = database.state.queries.find(({ sql }) => /INSERT INTO purchase_items/.test(sql))
  assert.equal(response.status, 201)
  assert.equal(purchaseInsert.values[5], '80')
  assert.equal(itemInsert.values[6], '80')
  assert.equal(database.state.commits, 1)
})

test('mocked MariaDB repayment allocates against the tenant credit ledger transactionally', async (t) => {
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM customers/.test(sql)) return [{ id: 5, business_id: 42, outstanding_balance: '100.00' }]
      if (/FROM customer_payments/.test(sql)) return []
      if (/FROM sales/.test(sql) && /payment_status/.test(sql)) {
        return [{ id: 20, total: '100.00', amount_paid: '0.00', outstanding_balance: '100.00', payment_status: 'unpaid' }]
      }
      if (/FROM customer_opening_balances/.test(sql)) return []
      if (/SUM\(outstanding_balance\)/.test(sql)) return [{ balance: '70.00' }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/customers/5/repay', {
    method: 'POST',
    body: { amount: 30, method: 'cash', idempotencyKey: 'repay-test-1' },
  })

  assert.equal(response.status, 200)
  assert.deepEqual(response.body.allocations, [{ saleId: 20, openingBalanceId: null, amount: 30 }])
  assert.ok(database.state.queries.some(({ sql, values }) => /business_id = \? AND customer_id = \?/.test(sql) && values.includes(42)))
  assert.equal(database.state.commits, 1)
  assert.equal(database.state.rollbacks, 0)
})

test('mocked MariaDB purchase cancellation writes a reversal and restores cost atomically', async (t) => {
  const product = { id: 3, business_id: 42, name: 'Tea', stock_quantity: '5', cost_price: '15.00' }
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM purchases WHERE id/.test(sql)) {
        return [{ id: 70, business_id: 42, status: 'received', payment_status: 'unpaid', amount_paid: '0.00', branch_id: null, purchase_reference: 'PO-70' }]
      }
      if (/FROM purchase_items/.test(sql) && /ORDER BY id FOR UPDATE/.test(sql)) {
        return [{ id: 71, product_id: 3, quantity: '2.00', cost_price: '15.00', previous_cost_price: '10.00' }]
      }
      if (/FROM inventory_movements/.test(sql) && /reference_type = 'purchase'/.test(sql)) {
        return [{ id: 72, branch_id: null, product_id: 3, movement_type: 'received', quantity: '2.00' }]
      }
      if (/SELECT id, name, stock_quantity, cost_price FROM products/.test(sql)) return [product]
      if (/ORDER BY purchase.id DESC, item.id DESC LIMIT 1/.test(sql) && /status != 'cancelled'/.test(sql)) {
        return [{ cost_price: '10.00' }]
      }
      if (/SELECT item.cost_price/.test(sql)) return [{ cost_price: '15.00' }]
      if (/FROM products/.test(sql)) return [product]
      if (/allow_negative_stock/.test(sql)) return [{ allow_negative_stock: 0 }]
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/purchases/70/cancel', {
    method: 'POST',
    body: { reason: 'Supplier return approved' },
  })

  assert.equal(response.status, 200, JSON.stringify({ response: response.body, queries: database.state.queries }))
  assert.equal(response.body.reversalReference, 'PUR-REV-70')
  assert.ok(database.state.queries.some(({ sql }) => /reference_type, reference_id, reversal_of_movement_id/.test(sql)))
  assert.ok(database.state.queries.some(({ sql, values }) => /UPDATE products SET cost_price/.test(sql) && values[0] === '10'))
  assert.equal(database.state.commits, 1)
})

test('mocked MariaDB transfers reject branches outside the authenticated business', async (t) => {
  const database = fakeDatabase({
    select: async (sql) => {
      if (/FROM products/.test(sql)) return [{ id: 3, business_id: 42, stock_quantity: '5', name: 'Tea' }]
      if (/FROM branches WHERE business_id = \? AND id IN/.test(sql)) return []
      return []
    },
  })
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/inventory/transfer', {
    method: 'POST',
    body: { productId: 3, fromBranchId: 10, toBranchId: 11, quantity: 1 },
  })

  assert.equal(response.status, 400)
  assert.match(response.body.error, /Branch not found/)
  assert.deepEqual(database.state.queries.find(({ sql }) => /FROM branches WHERE business_id/.test(sql)).values, [42, 10, 11])
  assert.equal(database.state.commits, 0)
  assert.equal(database.state.rollbacks, 1)
})

test('mocked MariaDB support ticket lookups remain tenant-scoped', async (t) => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database)
  t.after(server.close)

  const response = await request(server.base, '/api/support/tickets/HH-OTHER')

  assert.equal(response.status, 404)
  assert.deepEqual(database.state.queries[0].values, [42, 'HH-OTHER'])
  assert.match(database.state.queries[0].sql, /business_id = \? AND ticket_ref = \?/)
})

test('mocked MariaDB read APIs remain scoped across business modules', async (t) => {
  const paths = [
    '/api/customers',
    '/api/suppliers',
    '/api/purchases',
    '/api/expense-categories',
    '/api/expenses',
    '/api/employees',
    '/api/branches',
    '/api/notifications',
    '/api/inventory/transfers',
    '/api/sales',
    '/api/dashboard',
    '/api/reports',
  ]
  const database = fakeDatabase()
  const server = await startBusinessApi(database)
  t.after(server.close)

  for (const path of paths) {
    database.state.queries.length = 0
    const response = await request(server.base, path)
    assert.equal(response.status, 200, path)
    assert.ok(database.state.queries.length > 0, path)
    assert.ok(
      database.state.queries.every(({ sql, values }) =>
        sql.includes('business_id = ?') && values.includes(42)
      ),
      `unscoped query for ${path}`
    )
  }
})

test('mocked MariaDB mutation role matrix denies non-privileged writes before SQL', async (t) => {
  const paths = [
    '/api/categories',
    '/api/suppliers',
    '/api/expenses',
    '/api/branches',
    '/api/employees',
    '/api/settings/business',
    '/api/subscription/pay',
    '/api/support/tickets/HH-1/responses',
  ]
  const database = fakeDatabase()
  const server = await startBusinessApi(database, { role: 'cashier' })
  t.after(server.close)

  for (const path of paths) {
    const response = await request(server.base, path, { method: 'POST', body: {} })
    assert.equal(response.status, 403, path)
  }
  assert.equal(database.state.queries.length, 0)
})

test('branch catalogue returns selected-branch stock rather than company total', async t => {
  const database = fakeDatabase({ select: async(sql) => sql.includes('FROM branches') ? [{id: 2}] :
    [{id: 3, business_id: 42, name: 'Tea', stock_quantity: '20', branch_quantity: '2', is_active: 1}] })
  const server = await startBusinessApi(database); t.after(server.close)
  const response = await request(server.base, '/api/products?branchId=2')
  assert.equal(response.status, 200)
  assert.equal(response.body[0].stock_quantity, 2)
  assert.deepEqual(database.state.queries[1].values, [2,42])
})

test('branch catalogue rejects a branch outside the current business', async t => {
  const database = fakeDatabase()
  const server = await startBusinessApi(database); t.after(server.close)
  assert.equal((await request(server.base, '/api/products?branchId=2')).status, 400)
  assert.equal(database.state.queries.length, 1)
})

test('checkout rolls back when company stock exists but selected branch has insufficient stock', async t => {
  const database = fakeDatabase({select: async sql => {
    if (sql.includes('FROM branches')) return [{id:2}]
    if (sql.includes('FROM products')) return [{id:3,name:'Tea',selling_price:'100',cost_price:'60',tax_rate:'0',stock_quantity:'20',is_active:1}]
    if (sql.includes('allow_negative_stock')) return [{allow_negative_stock:0}]
    if (sql.includes('COUNT(*) AS c FROM sales')) return [{c:0}]
    if (sql.includes('FROM branch_stock')) return [{quantity:'1'}]
    return []
  }})
  const server = await startBusinessApi(database); t.after(server.close)
  const result = await request(server.base, '/api/sales/checkout', {method:'POST',body:{
    branchId:2,items:[{product_id:3,quantity:2}],payments:[{method:'cash',amount:200}],idempotencyKey:'branch-test'
  }})
  assert.equal(result.status,400)
  assert.match(result.body.error,/selected branch/)
  assert.equal(database.state.rollbacks,1)
  assert.equal(database.state.commits,0)
  assert.ok(!database.state.queries.some(q => q.sql.includes('UPDATE products SET stock_quantity')))
})

test('checkout rejects duplicate product lines that collectively exceed company stock', async t => {
  const database = fakeDatabase({select: async sql => {
    if (sql.includes('FROM products')) return [{id:3,name:'Tea',selling_price:'100',cost_price:'60',tax_rate:'0',stock_quantity:'3',is_active:1}]
    if (sql.includes('allow_negative_stock')) return [{allow_negative_stock:0}]
    return []
  }})
  const server = await startBusinessApi(database); t.after(server.close)
  const result = await request(server.base,'/api/sales/checkout',{method:'POST',body:{
    items:[{product_id:3,quantity:2},{product_id:3,quantity:2}],payments:[{method:'cash',amount:400}]
  }})
  assert.equal(result.status,400)
  assert.match(result.body.error,/Insufficient stock/)
  assert.equal(database.state.rollbacks,1)
})

test('customer sales history is tenant and customer scoped', async t => {
  const database = fakeDatabase({ select: async sql => sql.includes('FROM customers') ? [{id:8}] : [{id:4,customer_id:8}] })
  const server = await startBusinessApi(database); t.after(server.close)
  const result = await request(server.base,'/api/sales?customerId=8')
  assert.equal(result.status,200)
  assert.match(database.state.queries[1].sql,/business_id = \? AND customer_id = \?/)
  assert.deepEqual(database.state.queries[1].values,[42,8])
})
