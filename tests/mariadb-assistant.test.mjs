import assert from 'node:assert/strict'
import express from 'express'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createMariaDbBusinessRouter } from '../server/mariadb/business-api.js'

function clone(value) {
  return structuredClone(value)
}

function makeDatabase({
  products = [],
  categories = [],
  branches = [],
  branchStock = [],
  failAudit = false,
  failCommit = false,
} = {}) {
  const state = {
    products: clone(products),
    categories: clone(categories),
    branches: clone(branches),
    branchStock: clone(branchStock),
    movements: [],
    audits: [],
    operations: [],
    queries: [],
    nextProductId: Math.max(0, ...products.map((product) => product.id)) + 1,
    nextOperationId: 1,
    nextMovementId: 1,
    commits: 0,
    rollbacks: 0,
    failAudit,
    failCommit,
  }

  function snapshot() {
    return {
      products: clone(state.products),
      branchStock: clone(state.branchStock),
      movements: clone(state.movements),
      audits: clone(state.audits),
      operations: clone(state.operations),
      nextProductId: state.nextProductId,
      nextOperationId: state.nextOperationId,
      nextMovementId: state.nextMovementId,
    }
  }

  function restore(saved) {
    for (const [key, value] of Object.entries(saved)) state[key] = clone(value)
  }

  const savepoints = new Map()
  const database = {
    state,
    async select(sql, values = []) {
      state.queries.push({ sql, values: clone(values) })
      if (sql.includes('FROM assistant_operations')) {
        let row
        if (sql.includes('request_id = ?')) {
          row = state.operations.find((item) =>
            item.business_id === values[0] && item.user_id === values[1] && item.request_id === values[2])
        } else {
          row = state.operations.find((item) =>
            item.operation_id === values[0] && item.business_id === values[1] && item.user_id === values[2])
        }
        return row ? [{ ...row, expired: 0 }] : []
      }
      if (sql.includes('FROM branches WHERE business_id = ?')) {
        return state.branches.filter((branch) => branch.business_id === values[0] && branch.is_active !== 0)
      }
      if (sql.includes('FROM branches WHERE id = ? AND business_id = ?')) {
        return state.branches.filter((branch) => branch.id === values[0] && branch.business_id === values[1])
      }
      if (sql.includes('FROM product_categories')) {
        return state.categories.filter((category) =>
          category.business_id === values[0] && category.name.toLowerCase() === String(values[1]).toLowerCase())
      }
      if (sql.includes('FROM branch_stock AS stock')) {
        const [business, branchId, productId] = values
        const branch = state.branches.find((item) => item.id === branchId && item.business_id === business)
        const stock = state.branchStock.find((item) => item.branch_id === branchId && item.product_id === productId)
        return branch && stock ? [{ quantity: stock.quantity }] : []
      }
      if (sql.includes('FROM products') && sql.includes('LOWER(TRIM(name)) = LOWER(?)')) {
        const [businessId, name] = values
        return state.products.filter((product) => product.business_id === businessId
          && product.name.trim().toLowerCase() === name.trim().toLowerCase())
          .slice(0, 6)
      }
      if (sql.includes('FROM products') && sql.includes('LOWER(name) = LOWER(?) OR LOWER(sku)')) {
        const [businessId, name, sku, barcode] = values
        return state.products.filter((product) => product.business_id === businessId && product.is_active !== 0
          && (product.name.toLowerCase() === name.toLowerCase()
            || product.sku.toLowerCase() === sku.toLowerCase()
            || String(product.barcode ?? '').toLowerCase() === barcode.toLowerCase())).slice(0, 6)
      }
      if (sql.includes('FROM products') && sql.includes('LOWER(name) LIKE LOWER(?)')) {
        const [businessId, pattern] = values
        const needle = pattern.slice(1, -1).toLowerCase()
        return state.products.filter((product) => product.business_id === businessId
          && product.is_active !== 0 && product.name.toLowerCase().includes(needle)).slice(0, 6)
      }
      if (sql.includes('FROM products WHERE business_id = ? AND sku = ?')) {
        return state.products.filter((product) => product.business_id === values[0] && product.sku === values[1])
      }
      if (sql.includes('FROM products WHERE id = ? AND business_id = ?')) {
        const product = state.products.find((item) => item.id === values[0] && item.business_id === values[1])
        return product ? [product] : []
      }
      if (sql.includes('FROM products AS product') || sql.includes('FROM products WHERE business_id = ?')) {
        return state.products.filter((product) => product.business_id === values[0])
      }
      if (sql.includes('FROM businesses')) return [{ allow_negative_stock: 0 }]
      return []
    },
    async execute(sql, values = []) {
      state.queries.push({ sql, values: clone(values) })
      if (sql.startsWith('SAVEPOINT ')) {
        savepoints.set(sql.slice('SAVEPOINT '.length), snapshot())
        return { affectedRows: 0, insertId: 0 }
      }
      if (sql.startsWith('ROLLBACK TO SAVEPOINT ')) {
        const saved = savepoints.get(sql.slice('ROLLBACK TO SAVEPOINT '.length))
        if (saved) restore(saved)
        return { affectedRows: 0, insertId: 0 }
      }
      if (sql.startsWith('RELEASE SAVEPOINT ')) {
        savepoints.delete(sql.slice('RELEASE SAVEPOINT '.length))
        return { affectedRows: 0, insertId: 0 }
      }
      if (sql.includes('INSERT INTO assistant_operations')) {
        const [operation_id, business_id, user_id, request_id, request_hash, proposal_json] = values
        const id = state.nextOperationId++
        state.operations.push({
          id, operation_id, business_id, user_id, request_id, request_hash,
          status: 'pending', proposal_json, result_json: null, expired: 0,
        })
        return { affectedRows: 1, insertId: id }
      }
      if (sql.includes('UPDATE assistant_operations') && sql.includes("status = 'completed'")) {
        const [result_json, id] = values
        const operation = state.operations.find((item) => item.id === id)
        operation.status = 'completed'
        operation.result_json = result_json
        return { affectedRows: 1, insertId: 0 }
      }
      if (sql.includes('UPDATE assistant_operations') && sql.includes("status = 'cancelled'")) {
        const operation = state.operations.find((item) => item.id === values[0])
        if (operation) operation.status = 'cancelled'
        return { affectedRows: 1, insertId: 0 }
      }
      if (sql.includes('INSERT INTO products')) {
        const [business_id, category_id, name, sku, barcode, cost_price, selling_price, unit] = values
        if (state.products.some((item) => item.business_id === business_id && item.sku === sku)) {
          throw Object.assign(new Error('Duplicate SKU'), { code: 'ER_DUP_ENTRY' })
        }
        const id = state.nextProductId++
        state.products.push({
          id, business_id, category_id, name, sku, barcode, cost_price, selling_price,
          stock_quantity: 0, min_stock_level: 5, unit, is_active: 1,
        })
        return { affectedRows: 1, insertId: id }
      }
      if (sql.startsWith('UPDATE products SET stock_quantity')) {
        const [quantity, productId, businessId] = values
        const product = state.products.find((item) => item.id === productId && item.business_id === businessId)
        if (product) product.stock_quantity = quantity
        return { affectedRows: product ? 1 : 0, insertId: 0 }
      }
      if (sql.includes('INSERT INTO branch_stock')) {
        const [business_id, branch_id, product_id, quantity] = values
        let row = state.branchStock.find((item) => item.branch_id === branch_id && item.product_id === product_id)
        if (!row) {
          row = { business_id, branch_id, product_id, quantity: 0 }
          state.branchStock.push(row)
        }
        row.quantity = Number(row.quantity) + Number(quantity)
        return { affectedRows: 1, insertId: 0 }
      }
      if (sql.includes('INSERT INTO inventory_movements')) {
        state.movements.push({
          id: state.nextMovementId++,
          business_id: values[0],
          branch_id: values[1],
          product_id: values[2],
          movement_type: values[3],
          quantity: values[4],
          previous_quantity: values[5],
          new_quantity: values[6],
          reference_type: values[7],
          reference_id: values[8],
          notes: values[10],
        })
        return { affectedRows: 1, insertId: state.nextMovementId - 1 }
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        if (state.failAudit) throw Object.assign(new Error('Database failure'), { code: 'ER_ACCESS_DENIED_ERROR' })
        state.audits.push({
          business_id: values[0],
          action: values[1],
          entity_type: values[2],
          entity_id: values[3],
          details: JSON.parse(values[4]),
        })
        return { affectedRows: 1, insertId: state.audits.length }
      }
      if (sql.startsWith('UPDATE products SET') && sql.includes('selling_price = ?')) {
        const productId = values.at(-2)
        const businessId = values.at(-1)
        const product = state.products.find((item) => item.id === productId && item.business_id === businessId)
        if (!product) return { affectedRows: 0, insertId: 0 }
        let offset = 0
        if (sql.includes('selling_price = ?')) product.selling_price = values[offset++]
        if (sql.includes('cost_price = ?')) product.cost_price = values[offset]
        return { affectedRows: 1, insertId: 0 }
      }
      return { affectedRows: 1, insertId: 1 }
    },
    async transaction(operation) {
      const before = snapshot()
      try {
        const result = await operation(database)
        if (state.failCommit) throw new Error('Simulated transaction commit failure.')
        state.commits += 1
        return result
      } catch (cause) {
        restore(before)
        state.rollbacks += 1
        throw cause
      }
    },
  }
  return database
}

function startAssistantApi({
  database = makeDatabase(),
  role = 'owner',
  businessId = 42,
  userId = 7,
  env = { ASSISTANT_API_KEY: 'test-secret', ASSISTANT_PROVIDER: 'openai-compatible' },
  plan = null,
  fetchImpl,
} = {}) {
  let currentPlan = plan
  const calls = []
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    if (!req.headers.authorization) return res.status(401).json({ error: 'Authentication required.' })
    req.session = { business_id: businessId, user_id: userId }
    req.role = role
    next()
  })
  app.use(createMariaDbBusinessRouter({
    database,
    deliverSupportEmail: async () => 'not_configured',
    supportEmail: null,
    assistantOptions: {
      env,
      fetchImpl: fetchImpl ?? (async (_url, init) => {
        calls.push(JSON.parse(init.body))
        return {
          ok: true,
          async json() {
            return { choices: [{ message: { content: JSON.stringify(currentPlan) } }] }
          },
        }
      }),
    },
  }))
  const server = app.listen(0)
  return new Promise((resolve) => {
    server.once('listening', () => resolve({
      database,
      calls,
      setPlan(value) { currentPlan = value },
      base: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done, reject) =>
        server.close((cause) => cause ? reject(cause) : done())),
    }))
  })
}

function action(type, overrides = {}) {
  return {
    type,
    name: null,
    sku: null,
    barcode: null,
    categoryName: null,
    costPrice: null,
    sellingPrice: null,
    openingQuantity: null,
    unit: null,
    productName: null,
    branchName: null,
    direction: null,
    quantity: null,
    newSellingPrice: null,
    newCostPrice: null,
    ...overrides,
  }
}

function plan({ kind = 'mutation', reply = 'Review this proposal.', actions = [], queryKind = 'none', search = null, category = null } = {}) {
  return {
    kind, reply, questions: [],
    query: { kind: queryKind, search, category, limit: 20 },
    actions,
  }
}

async function request(base, path, { method = 'POST', body, authenticated = true } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(authenticated ? { Authorization: 'Bearer test-session' } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

function confirmProduct(actionRow, changes = {}) {
  return {
    id: actionRow.id,
    type: 'create_product',
    name: actionRow.name,
    sku: actionRow.sku,
    barcode: actionRow.barcode,
    categoryName: actionRow.categoryName,
    costPrice: actionRow.costPrice,
    sellingPrice: actionRow.sellingPrice,
    openingQuantity: actionRow.openingQuantity,
    unit: actionRow.unit,
    branchName: actionRow.branchName,
    ...changes,
  }
}

test('assistant API requires an authenticated catalog role and configured provider', async (t) => {
  const denied = await startAssistantApi({ role: 'cashier' })
  t.after(denied.close)
  const forbidden = await request(denied.base, '/api/assistant/propose', {
    body: { message: 'show products', requestId: crypto.randomUUID() },
  })

  test('session, membership, and subscription middleware remain ahead of MariaDB assistant routes', async () => {
    const source = await readFile(new URL('../server/index.js', import.meta.url), 'utf8')
    const membershipGate = source.indexOf('// Every non-public API call must carry a valid session')
    const subscriptionGate = source.indexOf('if (!isApiRequest(req) || isSubscriptionRecoveryRoute(req)) return next()')
    const mariaDbRoutes = source.indexOf('app.use(createMariaDbBusinessRouter({')
    assert.ok(membershipGate >= 0 && subscriptionGate > membershipGate && mariaDbRoutes > subscriptionGate)
    const subscriptionRecovery = source.slice(source.indexOf('function isSubscriptionRecoveryRoute'), subscriptionGate)
    assert.doesNotMatch(subscriptionRecovery, /assistant/)
  })
  assert.equal(forbidden.status, 403)
  assert.equal(denied.calls.length, 0)

  const unauthenticated = await request(denied.base, '/api/assistant/propose', {
    authenticated: false,
    body: { message: 'show products', requestId: crypto.randomUUID() },
  })
  assert.equal(unauthenticated.status, 401)

  const unconfigured = await startAssistantApi({ env: {} })
  t.after(unconfigured.close)
  const unavailable = await request(unconfigured.base, '/api/assistant/propose', {
    body: { message: 'show products', requestId: crypto.randomUUID() },
  })
  assert.equal(unavailable.status, 503)
  assert.match(unavailable.body.error, /not configured/)
})

test('single product creation is proposed, reviewed, and recorded with opening stock and audit', async (t) => {
  const database = makeDatabase({
    branches: [{ id: 11, business_id: 42, name: 'Main', is_active: 1 }],
  })
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [action('create_product', {
      name: 'Coca-Cola 500ml', costPrice: 45, sellingPrice: 60, openingQuantity: 30, branchName: 'Main',
    })] }),
  })
  t.after(server.close)
  const requestId = crypto.randomUUID()
  const proposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Add Coca-Cola 500ml cost 45 selling 60 stock 30', requestId },
  })
  assert.equal(proposal.status, 201)
  assert.equal(database.state.products.length, 0)
  assert.equal(proposal.body.actions.length, 1)

  const response = await request(server.base, '/api/assistant/confirm', {
    body: {
      operationId: proposal.body.operationId,
      confirmed: true,
      actions: [confirmProduct(proposal.body.actions[0])],
    },
  })
  assert.equal(response.status, 200)
  assert.equal(response.body.results[0].status, 'created', JSON.stringify(response.body))
  assert.equal(database.state.products[0].stock_quantity, '30')
  assert.equal(database.state.movements.length, 1)
  assert.equal(database.state.movements[0].reference_type, 'assistant')
  assert.equal(database.state.movements[0].reference_id, 1)
  assert.deepEqual(database.state.branchStock, [{ business_id: 42, branch_id: 11, product_id: 1, quantity: 30 }])
  assert.equal(database.state.audits.length, 2)
  assert.equal(database.state.audits[0].details.user_id, 7)
  assert.equal(database.state.audits[1].details.via, 'assistant')
})

test('bulk product proposals support 50 products and require missing prices to be completed', async (t) => {
  const rows = Array.from({ length: 50 }, (_, index) => action('create_product', {
    name: `Product ${index + 1}`, costPrice: 10, sellingPrice: 20,
  }))
  const database = makeDatabase()
  const server = await startAssistantApi({ database, plan: plan({ actions: rows }) })
  t.after(server.close)
  const proposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create these products', requestId: crypto.randomUUID() },
  })
  assert.equal(proposal.status, 201)
  assert.equal(proposal.body.actions.length, 50)
  assert.equal(database.state.products.length, 0)
  const saved = await request(server.base, '/api/assistant/confirm', {
    body: {
      operationId: proposal.body.operationId,
      confirmed: true,
      actions: proposal.body.actions.map((row) => confirmProduct(row)),
    },
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.body.results.length, 50)
  assert.ok(saved.body.results.every((row) => row.status === 'created'), JSON.stringify(saved.body.results.slice(0, 3)))
  assert.equal(database.state.products.length, 50)

  const missing = await startAssistantApi({
    database: makeDatabase(),
    plan: plan({ actions: [action('create_product', { name: 'Unga wa Ngano' })] }),
  })
  t.after(missing.close)
  const incomplete = await request(missing.base, '/api/assistant/propose', {
    body: { message: 'Ongeza Unga wa Ngano', requestId: crypto.randomUUID() },
  })
  assert.equal(incomplete.status, 201)
  assert.ok(incomplete.body.actions[0].errors.some((item) => item.includes('Cost price is required')))
  assert.ok(incomplete.body.actions[0].errors.some((item) => item.includes('Selling price is required')))
})

test('duplicate products and invalid prices are detected before any row is saved', async (t) => {
  const database = makeDatabase({
    products: [{ id: 2, business_id: 42, name: 'Blue Band 500g', sku: 'BB500', barcode: null, cost_price: 80, selling_price: 100, stock_quantity: 5, unit: 'pcs', is_active: 1 }],
  })
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [
      action('create_product', { name: 'Blue Band 500g', costPrice: 80, sellingPrice: 100 }),
      action('create_product', { name: 'Bad price', costPrice: -5, sellingPrice: 10 }),
    ] }),
  })
  t.after(server.close)
  const proposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Add Blue Band and Bad price', requestId: crypto.randomUUID() },
  })
  assert.equal(proposal.status, 201)
  assert.ok(proposal.body.actions[0].errors.some((item) => item.includes('Possible duplicate')))
  assert.ok(proposal.body.actions[1].errors.some((item) => item.includes('Cost price')))
  const saved = await request(server.base, '/api/assistant/confirm', {
    body: {
      operationId: proposal.body.operationId,
      confirmed: true,
      actions: proposal.body.actions.map((row) => confirmProduct(row)),
    },
  })
  assert.deepEqual(saved.body.results.map((row) => row.status), ['failed', 'failed'])
  assert.equal(database.state.products.length, 1)
})

test('duplicate names inside one bulk proposal are flagged before confirmation', async (t) => {
  const server = await startAssistantApi({
    plan: plan({ actions: [
      action('create_product', { name: 'Tea 250g', costPrice: 20, sellingPrice: 30 }),
      action('create_product', { name: 'Tea 250g', costPrice: 21, sellingPrice: 31 }),
    ] }),
  })
  t.after(server.close)
  const response = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create a bulk tea list', requestId: crypto.randomUUID() },
  })
  assert.ok(response.body.actions.every((row) =>
    row.errors.some((item) => item.includes('Possible duplicate in this list'))))
})

test('reviewing bulk rows allows editing and removing individual rows before confirmation', async (t) => {
  const database = makeDatabase()
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [
      action('create_product', { name: 'Milk 500ml', costPrice: 30, sellingPrice: 45 }),
      action('create_product', { name: 'Discard this item', costPrice: 2, sellingPrice: 3 }),
    ] }),
  })
  t.after(server.close)
  const proposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Add two items', requestId: crypto.randomUUID() },
  })
  const confirmed = await request(server.base, '/api/assistant/confirm', {
    body: {
      operationId: proposal.body.operationId,
      confirmed: true,
      actions: [confirmProduct(proposal.body.actions[0], { name: 'Edited Milk 500ml', sellingPrice: '49.5' })],
    },
  })
  assert.equal(confirmed.body.results[0].name, 'Edited Milk 500ml', JSON.stringify(confirmed.body))
  assert.equal(database.state.products.length, 1)
  assert.equal(database.state.products[0].selling_price, '49.5')
  assert.match(confirmed.body.reply, /1 removed before confirmation/)
})

test('stock add, remove, and price changes use the verified tenant product and audit log', async (t) => {
  const database = makeDatabase({
    products: [{ id: 9, business_id: 42, name: 'Maize Flour', sku: 'MF-2', barcode: '12345', cost_price: 80, selling_price: 100, stock_quantity: '10', unit: 'packet', is_active: 1 }],
  })
  const server = await startAssistantApi({ database, plan: null })
  t.after(server.close)

  server.setPlan(plan({ actions: [action('stock_change', {
    productName: 'Maize Flour', direction: 'add', quantity: 5,
  })] }))
  const addProposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Add five packets to Maize Flour', requestId: crypto.randomUUID() },
  })
  assert.equal(addProposal.status, 201)
  const added = await request(server.base, '/api/assistant/confirm', {
    body: { operationId: addProposal.body.operationId, confirmed: true, actions: [{ id: 'row-1' }] },
  })
  assert.equal(added.body.results[0].newQuantity, 15, JSON.stringify(added.body))

  server.setPlan(plan({ actions: [action('stock_change', {
    productName: 'MF-2', direction: 'remove', quantity: 3,
  })] }))
  const removeProposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Punguza Maize Flour kwa 3 packets', requestId: crypto.randomUUID() },
  })
  const removed = await request(server.base, '/api/assistant/confirm', {
    body: { operationId: removeProposal.body.operationId, confirmed: true, actions: [{ id: 'row-1' }] },
  })
  assert.equal(removed.body.results[0].newQuantity, 12)

  server.setPlan(plan({ actions: [action('price_change', {
    productName: '12345', newSellingPrice: 125, newCostPrice: 85,
  })] }))
  const priceProposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Change selling price to 125', requestId: crypto.randomUUID() },
  })
  const priced = await request(server.base, '/api/assistant/confirm', {
    body: { operationId: priceProposal.body.operationId, confirmed: true, actions: [{ id: 'row-1' }] },
  })
  assert.equal(priced.body.results[0].newSellingPrice, 125)
  assert.equal(priced.body.results[0].newCostPrice, 85)
  assert.equal(database.state.products[0].stock_quantity, '12')
  assert.equal(database.state.products[0].selling_price, '125')
  assert.equal(database.state.products[0].cost_price, '85')
  assert.equal(database.state.movements.length, 2)
  assert.equal(database.state.audits.length, 3)
})

test('cancelled and duplicate confirmations cannot repeat a mutation', async (t) => {
  const database = makeDatabase()
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [action('create_product', { name: 'Tea 250g', costPrice: 20, sellingPrice: 30 })] }),
  })
  t.after(server.close)
  const requestId = crypto.randomUUID()
  const first = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create Tea 250g', requestId },
  })
  const replay = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create Tea 250g', requestId },
  })
  assert.equal(replay.body.operationId, first.body.operationId)
  assert.equal(server.calls.length, 1)
  const payload = {
    operationId: first.body.operationId,
    confirmed: true,
    actions: [confirmProduct(first.body.actions[0])],
  }
  const saved = await request(server.base, '/api/assistant/confirm', { body: payload })
  const duplicate = await request(server.base, '/api/assistant/confirm', { body: payload })
  assert.deepEqual(duplicate.body, saved.body)
  assert.equal(database.state.products.length, 1, JSON.stringify(saved.body))

  const pending = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create another Tea', requestId: crypto.randomUUID() },
  })
  const cancelled = await request(server.base, '/api/assistant/cancel', {
    body: { operationId: pending.body.operationId },
  })
  assert.equal(cancelled.body.kind, 'cancelled')
  assert.equal(database.state.products.length, 1)
})

test('failed audit writes roll back that row without leaving a successful product mutation', async (t) => {
  const database = makeDatabase({ failAudit: true })
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [action('create_product', { name: 'Failed Item', costPrice: 2, sellingPrice: 3 })] }),
  })

  test('a transaction commit failure rolls back every mutation and reports an error', async (t) => {
    const database = makeDatabase()
    const server = await startAssistantApi({
      database,
      plan: plan({ actions: [action('create_product', { name: 'Commit Failure', costPrice: 2, sellingPrice: 3 })] }),
    })
    t.after(server.close)
    const proposal = await request(server.base, '/api/assistant/propose', {
      body: { message: 'Create Commit Failure', requestId: crypto.randomUUID() },
    })
    database.state.failCommit = true
    const response = await request(server.base, '/api/assistant/confirm', {
      body: {
        operationId: proposal.body.operationId,
        confirmed: true,
        actions: [confirmProduct(proposal.body.actions[0])],
      },
    })
    assert.equal(response.status, 500)
    assert.equal(database.state.products.length, 0)
    assert.equal(database.state.audits.length, 0)
    assert.equal(database.state.operations[0].status, 'pending')
  })
  t.after(server.close)
  const proposal = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Create Failed Item', requestId: crypto.randomUUID() },
  })
  const response = await request(server.base, '/api/assistant/confirm', {
    body: {
      operationId: proposal.body.operationId,
      confirmed: true,
      actions: [confirmProduct(proposal.body.actions[0])],
    },
  })
  assert.equal(response.body.results[0].status, 'failed')
  assert.equal(database.state.products.length, 0)
  assert.equal(database.state.audits.length, 0)
})

test('assistant data remains tenant-scoped and foreign branches require clarification', async (t) => {
  const database = makeDatabase({
    products: [{ id: 1, business_id: 84, name: 'Private Flour', sku: 'PF', barcode: null, stock_quantity: 1, unit: 'bag', is_active: 1 }],
    branches: [{ id: 2, business_id: 84, name: 'Other business', is_active: 1 }],
  })

  test('multi-branch stock requests ask for a branch and reject foreign branch identifiers', async (t) => {
    const database = makeDatabase({
      products: [{ id: 1, business_id: 42, name: 'Oil', sku: 'OIL1', barcode: null, stock_quantity: 10, unit: 'carton', is_active: 1 }],
      branches: [
        { id: 10, business_id: 42, name: 'Nairobi', is_active: 1 },
        { id: 11, business_id: 42, name: 'Kisumu', is_active: 1 },
        { id: 12, business_id: 84, name: 'Foreign', is_active: 1 },
      ],
    })
    const server = await startAssistantApi({
      database,
      plan: plan({ actions: [action('stock_change', {
        productName: 'Oil', direction: 'add', quantity: 2,
      })] }),
    })
    t.after(server.close)
    const ambiguous = await request(server.base, '/api/assistant/propose', {
      body: { message: 'Add two cartons of oil', requestId: crypto.randomUUID() },
    })
    assert.equal(ambiguous.body.kind, 'clarification')
    assert.match(ambiguous.body.reply, /Choose the branch/)

    server.setPlan(plan({ actions: [action('stock_change', {
      productName: 'Oil', branchName: 'Foreign', direction: 'add', quantity: 2,
    })] }))
    const foreign = await request(server.base, '/api/assistant/propose', {
      body: { message: 'Add stock to a foreign branch', requestId: crypto.randomUUID() },
    })
    assert.equal(foreign.body.kind, 'clarification')
  })

  test('stock proposals reject invalid quantities and oversized requests', async (t) => {
    const server = await startAssistantApi({
      database: makeDatabase({
        products: [{ id: 1, business_id: 42, name: 'Rice', sku: 'R-1', barcode: null, stock_quantity: 4, unit: 'kg', is_active: 1 }],
      }),
      plan: plan({ actions: [action('stock_change', { productName: 'Rice', direction: 'add', quantity: -2 })] }),
    })
    t.after(server.close)
    const invalidQuantity = await request(server.base, '/api/assistant/propose', {
      body: { message: 'Add negative rice', requestId: crypto.randomUUID() },
    })
    assert.equal(invalidQuantity.body.kind, 'clarification')
    assert.match(invalidQuantity.body.reply, /non-negative|greater than zero/)

    const tooLong = await request(server.base, '/api/assistant/propose', {
      body: { message: 'x'.repeat(4001), requestId: crypto.randomUUID() },
    })
    assert.equal(tooLong.status, 413)
  })
  const server = await startAssistantApi({
    database,
    plan: plan({ actions: [action('stock_change', {
      productName: 'Private Flour', branchName: 'Other business', direction: 'add', quantity: 1,
    })] }),
  })
  t.after(server.close)
  const response = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Add one to Private Flour at Other business', requestId: crypto.randomUUID() },
  })
  assert.equal(response.body.kind, 'clarification')
  assert.match(response.body.reply, /No active product matches/)
  assert.ok(database.state.queries.every(({ sql, values }) =>
    !sql.includes('FROM products') || values.includes(42) || sql.includes('SAVEPOINT')))
})

test('provider failures and timeouts are reported without exposing provider details', async (t) => {
  const failed = await startAssistantApi({
    fetchImpl: async () => ({ ok: false, status: 500, async text() { return 'secret provider response' } }),
  })

  test('assistant provider requests are rate limited per authenticated member', async (t) => {
    const server = await startAssistantApi({
      plan: plan({ kind: 'clarification', reply: 'Which product?', actions: [] }),
    })
    t.after(server.close)
    const responses = []
    for (let index = 0; index < 21; index += 1) {
      responses.push(await request(server.base, '/api/assistant/propose', {
        body: { message: `Question ${index}`, requestId: crypto.randomUUID() },
      }))
    }
    assert.equal(responses.slice(0, 20).every((response) => response.status === 200), true)
    assert.equal(responses[20].status, 429)
    assert.equal(server.calls.length, 20)
  })
  t.after(failed.close)
  const unavailable = await request(failed.base, '/api/assistant/propose', {
    body: { message: 'show inventory', requestId: crypto.randomUUID() },
  })
  assert.equal(unavailable.status, 502)
  assert.doesNotMatch(JSON.stringify(unavailable.body), /secret provider response/)

  const timedOut = await startAssistantApi({
    env: { ASSISTANT_API_KEY: 'test-secret', ASSISTANT_TIMEOUT_MS: '1000' },
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('provider timeout')), { once: true })
    }),
  })
  t.after(timedOut.close)
  const timeoutResponse = await request(timedOut.base, '/api/assistant/propose', {
    body: { message: 'show inventory', requestId: crypto.randomUUID() },
  })
  assert.equal(timeoutResponse.status, 504)
  assert.match(timeoutResponse.body.error, /timed out/)
})

test('Swahili and English requests are passed to the configured provider using a strict JSON schema', async (t) => {
  const database = makeDatabase({
    products: [{ id: 3, business_id: 42, name: 'Sukari', sku: 'SUK-1', barcode: null, stock_quantity: 2, min_stock_level: 5, unit: 'kg', is_active: 1 }],
  })
  const server = await startAssistantApi({
    database,
    plan: plan({ kind: 'query', queryKind: 'low_stock' }),
  })
  t.after(server.close)
  const response = await request(server.base, '/api/assistant/propose', {
    body: { message: 'Nionyeshe bidhaa zenye stock kidogo', requestId: crypto.randomUUID() },
  })
  assert.equal(response.body.kind, 'query')
  assert.equal(response.body.rows[0].name, 'Sukari')
  assert.match(response.body.reply, /Bidhaa 1 ziko/)
  assert.match(server.calls[0].messages[0].content, /everyday Kenyan Swahili/)
  assert.match(server.calls[0].messages[0].content, /50 packets of unga at 120 bob each/)
  assert.match(server.calls[0].messages[0].content, /Do not silently convert cartons/)
  assert.equal(server.calls[0].response_format.json_schema.strict, true)
  assert.match(server.calls[0].messages.at(-1).content, /Nionyeshe bidhaa/)
})

test('invalid structured model responses are rejected', async (t) => {
  const server = await startAssistantApi({
    fetchImpl: async () => ({
      ok: true,
      async json() { return { choices: [{ message: { content: '{"kind":"mutation","actions":[{"type":"sql"}]}' } }] } },
    }),
  })
  t.after(server.close)
  const response = await request(server.base, '/api/assistant/propose', {
    body: { message: 'do something', requestId: crypto.randomUUID() },
  })
  assert.equal(response.status, 502)
  assert.match(response.body.error, /invalid response|unsupported action/)
})

test('accountants get read-only insights without a model, never catalogue mutations', async (t) => {
  const server = await startAssistantApi({ role:'accountant', env:{} })
  t.after(server.close)
  const help = await request(server.base, '/api/assistant/propose', {body:{message:'How long is the free trial?',requestId:crypto.randomUUID()}})
  assert.equal(help.status,200)
  assert.match(help.body.reply,/7-day/)
  const mutation = await request(server.base, '/api/assistant/propose', {body:{message:'Add new product oil',requestId:crypto.randomUUID()}})
  assert.equal(mutation.status,403)
  assert.equal((await request(server.base, '/api/assistant/confirm', {body:{confirmed:true}})).status,403)
  assert.equal((await request(server.base, '/api/assistant/scan', {body:{}})).status,403)
  assert.equal(server.calls.length,0)
})
test('inventory managers cannot access financial insights or send business figures to model', async (t) => {
  const server = await startAssistantApi({role:'inventory_manager'})
  t.after(server.close)
  const response = await request(server.base, '/api/assistant/propose', {body:{message:'Sales today',requestId:crypto.randomUUID()}})
  assert.equal(response.status,403)
  assert.equal(server.calls.length,0)
})

test('recognized financial question bypasses provider and uses session business and selected branch', async (t) => {
  const database = makeDatabase()
  const original = database.select.bind(database)
  const reads = []
  database.select = async (sql, params) => {
    if (sql.includes('SELECT currency, timezone FROM businesses')) { assert.deepEqual(params,[42]); return [{currency:'KES',timezone:'Africa/Nairobi'}] }
    if (sql.includes('SELECT name FROM branches')) { assert.deepEqual(params,[42,11]); return [{name:'Main'}] }
    if (sql.includes('FROM sales s WHERE')) { reads.push(params); assert.equal(params[0],42); assert.equal(params[3],11); return [{transactions:1,total:'150',tax:'0',paid:'100',outstanding:'50'}] }
    return original(sql,params)
  }
  const server = await startAssistantApi({database,env:{}})
  t.after(server.close)
  const result = await request(server.base,'/api/assistant/propose',{body:{message:'Sales today',branchId:11,businessId:999,requestId:crypto.randomUUID()}})
  assert.equal(result.status,200)
  assert.match(result.body.reply,/Branch: Main/)
  assert.match(result.body.reply,/KES 150/)
  assert.equal(reads.length,1)
  assert.equal(server.calls.length,0)
  assert.equal(database.state.operations.length,0)
})
