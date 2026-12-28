import { Router } from 'express'
import crypto from 'node:crypto'
import {
  decimal,
  decimalAdd,
  decimalCompare,
  decimalDivide,
  decimalMax,
  decimalMin,
  decimalMultiply,
  decimalMultiplyDivide,
  decimalNumber,
  decimalSubtract,
  decimalSum,
  decimalText,
} from './decimal.js'
import { createMariaDbAssistantRouter } from './assistant.js'

const CATALOG_ROLES = new Set(['owner', 'admin', 'manager', 'inventory_manager'])
const SELL_ROLES = new Set(['owner', 'admin', 'manager', 'cashier'])
const OPS_ROLES = new Set(['owner', 'admin', 'manager', 'accountant'])
const PURCHASE_ROLES = new Set(['owner', 'admin', 'manager', 'accountant', 'inventory_manager'])
const ADMIN_ROLES = new Set(['owner', 'admin'])
const ASSIGNABLE_ROLES = new Set(['admin', 'manager', 'cashier', 'inventory_manager', 'accountant'])
const PAYMENT_METHODS = new Set(['cash', 'mpesa', 'bank', 'card'])
const MOVEMENT_TYPES = new Set([
  'initial', 'received', 'damaged', 'adjustment', 'correction', 'returned',
  'adjustment_in', 'adjustment_out', 'transfer_in',
])
const DECREASE_TYPES = new Set(['sold', 'damaged', 'transfer_out', 'purchase_reversal'])
const SUPPORT_CATEGORIES = new Set(['general', 'billing', 'technical', 'account', 'other'])
const SUPPORT_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED'])
const DECIMAL_API_FIELDS = new Set([
  'amount', 'amount_paid', 'credit_limit', 'cost_price', 'discount_amount',
  'line_total', 'min_stock_level', 'new_quantity', 'original_amount',
  'original_balance', 'outstanding_balance', 'previous_cost_price', 'previous_quantity',
  'quantity', 'remaining_balance', 'selling_price', 'stock_quantity', 'total_purchases',
  'subtotal', 'tax_amount', 'tax_rate', 'total', 'total_amount', 'unit_price',
])

function normalizeApiDecimals(value) {
  if (Array.isArray(value)) return value.map(normalizeApiDecimals)
  if (!value || typeof value !== 'object') return value
  const normalized = { ...value }
  for (const [field, item] of Object.entries(normalized)) {
    if (DECIMAL_API_FIELDS.has(field) && item !== null && item !== undefined) {
      normalized[field] = decimalNumber(item)
    } else if (item && typeof item === 'object') {
      normalized[field] = normalizeApiDecimals(item)
    }
  }
  return normalized
}

function safeId(value) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (!Number.isSafeInteger(id) || id < 1) return null
  return id
}

function insertId(result) {
  if (!Number.isSafeInteger(result.insertId) || result.insertId < 1) {
    throw new Error('Database returned an invalid generated identifier.')
  }
  return result.insertId
}

function bool(value) {
  return value === 1 || value === true
}

function timestamp(date = new Date()) {
  return date.toISOString().slice(0, 23).replace('T', ' ')
}

function inputDecimal(value, label) {
  try {
    return decimal(value)
  } catch {
    throw Object.assign(new Error(`${label} must be a valid decimal number.`), { status: 400 })
  }
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch((error) => {
    if (error?.status && Number.isInteger(error.status)) {
      return res.status(error.status).json({ error: error.message })
    }
    return next(error)
  })
}

function publicErrorMessage(error) {
  if (typeof error?.code === 'string') return 'The database operation could not be completed.'
  return error instanceof Error ? error.message : 'The operation could not be completed.'
}

function businessId(req) {
  const id = safeId(req.session?.business_id)
  if (!id) throw Object.assign(new Error('Authenticated business context is unavailable.'), { status: 403 })
  return id
}

function validateBranchId(value) {
  if (value === undefined || value === null || value === '') return null
  const id = safeId(Number(value))
  if (!id) throw Object.assign(new Error('Branch not found'), { status: 400 })
  return id
}

async function assertBranch(tx, id, bid) {
  if (id === null) return
  const rows = await tx.select('SELECT id FROM branches WHERE id = ? AND business_id = ? LIMIT 1', [id, bid])
  if (!rows.length) throw Object.assign(new Error('Branch not found'), { status: 400 })
}

async function assertEntity(tx, table, id, bid, label) {
  if (id === undefined || id === null || id === '') return null
  const safe = safeId(Number(id))
  if (!safe) throw Object.assign(new Error(`${label} not found`), { status: 400 })
  const rows = await tx.select(`SELECT id FROM ${table} WHERE id = ? AND business_id = ? LIMIT 1`, [safe, bid])
  if (!rows.length) throw Object.assign(new Error(`${label} not found`), { status: 400 })
  return safe
}

async function audit(tx, bid, action, entityType, entityId, details = null) {
  await tx.execute(
    'INSERT INTO audit_logs (business_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)',
    [bid, action, entityType, entityId, details === null ? null : JSON.stringify(details)]
  )
}

async function recordMovement(tx, bid, branchId, productId, type, quantity, referenceType, referenceId, notes, reversalId = null) {
  if (!MOVEMENT_TYPES.has(type) && !DECREASE_TYPES.has(type)) {
    throw new Error('Invalid inventory movement type')
  }
  const products = await tx.select(
    'SELECT * FROM products WHERE id = ? AND business_id = ? FOR UPDATE',
    [productId, bid]
  )
  const product = products[0]
  if (!product) throw new Error('Product not found')
  await assertBranch(tx, branchId, bid)
  const businesses = await tx.select('SELECT allow_negative_stock FROM businesses WHERE id = ? LIMIT 1', [bid])
  const previous = decimal(product.stock_quantity)
  const delta = decimal(quantity)
  if (decimalCompare(delta, 0) <= 0) {
    throw new Error('Invalid inventory quantity')
  }
  const next = DECREASE_TYPES.has(type) ? decimalSubtract(previous, delta) : decimalAdd(previous, delta)
  if (decimalCompare(next, 0) < 0 && (!bool(businesses[0]?.allow_negative_stock) || type === 'purchase_reversal')) {
    throw new Error(`Insufficient stock for ${product.name}: would go negative`)
  }
  if (branchId && DECREASE_TYPES.has(type) && (!bool(businesses[0]?.allow_negative_stock) || type === 'purchase_reversal' || type === 'transfer_out')) {
    const rows = await tx.select(
      'SELECT quantity FROM branch_stock WHERE business_id = ? AND branch_id = ? AND product_id = ? FOR UPDATE',
      [bid, branchId, productId])
    if (decimalCompare(rows[0]?.quantity ?? 0, delta) < 0) {
      throw new Error(`Insufficient stock at selected branch for ${product.name}`)
    }
  }
  await tx.execute(
    'UPDATE products SET stock_quantity = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
    [decimalText(next), productId, bid]
  )
  if (branchId) {
    const signed = DECREASE_TYPES.has(type) ? decimalSubtract(0, delta) : delta
    await tx.execute(
      `INSERT INTO branch_stock (business_id, branch_id, product_id, quantity)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE quantity = quantity + VALUES(quantity), updated_at = UTC_TIMESTAMP(3)`,
      [bid, branchId, productId, decimalText(signed)]
    )
  }
  const movement = await tx.execute(
    `INSERT INTO inventory_movements
      (business_id, branch_id, product_id, movement_type, quantity, previous_quantity,
       new_quantity, reference_type, reference_id, reversal_of_movement_id, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [bid, branchId, productId, type, decimalText(delta), decimalText(previous), decimalText(next), referenceType, referenceId,
      type === 'purchase_reversal' ? reversalId : null, notes]
  )
  return { quantity: decimalNumber(next), movementId: insertId(movement), product }
}

function supportInput(req) {
  const name = String(req.body?.name ?? '').trim()
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const subject = String(req.body?.subject ?? '').trim().replace(/\s+/g, ' ')
  const message = String(req.body?.message ?? '').trim()
  const category = String(req.body?.category ?? 'general').trim().toLowerCase()
  const idempotencyKey = String(req.get('Idempotency-Key') ?? req.body?.idempotencyKey ?? '').trim()
  const errors = []
  if (!name || name.length > 120) errors.push('Enter your name (up to 120 characters).')
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Enter a valid reply-to email address.')
  if (!subject || subject.length > 120) errors.push('Enter a subject (up to 120 characters).')
  if (message.length < 10 || message.length > 5000) errors.push('Your message must be between 10 and 5000 characters.')
  if (!SUPPORT_CATEGORIES.has(category)) errors.push('Choose a valid support category.')
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) errors.push('A valid ticket submission key is required.')
  return { name, email, subject, message, category, idempotencyKey, error: errors.join(' ') || null }
}

export function createMariaDbBusinessRouter({
  database,
  deliverSupportEmail,
  supportEmail,
  assistantOptions = {},
  now = () => new Date(),
}) {
  const router = Router()
  router.use((_req, res, next) => {
    const sendJson = res.json.bind(res)
    res.json = (value) => sendJson(normalizeApiDecimals(value))
    next()
  })
  const tx = (operation) => database.transaction(operation)

  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next()
    const path = req.path
    let allowed
    if (path === '/api/assistant/propose') allowed = new Set([...CATALOG_ROLES, ...OPS_ROLES])
    else if (/^\/api\/(assistant\/|categories|products|inventory\/(adjust|transfer))/.test(path)) allowed = CATALOG_ROLES
    else if (path === '/api/sales/checkout') allowed = SELL_ROLES
    else if (/^\/api\/customers(\/|$)/.test(path)) allowed = SELL_ROLES
    else if (/^\/api\/(suppliers|expense-categories|expenses)(\/|$)/.test(path)) allowed = OPS_ROLES
    else if (/^\/api\/purchases(\/|$)/.test(path)) allowed = PURCHASE_ROLES
    else if (/^\/api\/(employees|branches|settings)(\/|$)/.test(path)) allowed = ADMIN_ROLES
    else if (path === '/api/subscription/pay' || /^\/api\/subscription\/payments\/\d+$/.test(path)) allowed = ADMIN_ROLES
    else if (/^\/api\/support\/tickets\/[^/]+\/(status|responses)$/.test(path)) allowed = ADMIN_ROLES
    if (allowed && !allowed.has(req.role)) {
      return res.status(403).json({ error: `This action is not permitted for the ${req.role} role.` })
    }
    return next()
  })
  router.use(createMariaDbAssistantRouter({
    ...assistantOptions,
    database,
    transaction: tx,
    businessId,
    audit,
    recordMovement,
    assertBranch,
  }))

  router.get('/api/stats', asyncRoute(async (_req, res) => {
    const [businesses, products, branches, sales30d, todaySales, lowStock, latest] = await Promise.all([
      database.select('SELECT COUNT(DISTINCT business_id) AS c FROM sessions WHERE expires_at > UTC_TIMESTAMP(3)'),
      database.select(`SELECT COUNT(*) AS c FROM products WHERE is_active = 1 AND business_id IN
        (SELECT DISTINCT business_id FROM sessions WHERE expires_at > UTC_TIMESTAMP(3))`),
      database.select(`SELECT COUNT(*) AS c FROM branches WHERE is_active = 1 AND business_id IN
        (SELECT DISTINCT business_id FROM sessions WHERE expires_at > UTC_TIMESTAMP(3))`),
      database.select(`SELECT COALESCE(SUM(total), 0) AS s FROM sales
        WHERE status != 'voided' AND business_id IN (SELECT DISTINCT business_id FROM sessions)
          AND sale_date >= UTC_TIMESTAMP(3) - INTERVAL 30 DAY`),
      database.select(`SELECT COALESCE(SUM(total), 0) AS s FROM sales
        WHERE status != 'voided' AND business_id IN (SELECT DISTINCT business_id FROM sessions)
          AND DATE(sale_date) = UTC_DATE()`),
      database.select(`SELECT COUNT(*) AS c FROM products WHERE is_active = 1 AND stock_quantity <= min_stock_level
        AND business_id IN (SELECT DISTINCT business_id FROM sessions WHERE expires_at > UTC_TIMESTAMP(3))`),
      database.select(`SELECT total FROM sales WHERE status != 'voided'
        AND business_id IN (SELECT DISTINCT business_id FROM sessions) ORDER BY id DESC LIMIT 1`),
    ])
    res.json({
      businesses: businesses[0]?.c ?? 0,
      products: products[0]?.c ?? 0,
      branches: branches[0]?.c ?? 0,
      sales30d: decimalNumber(sales30d[0]?.s ?? 0),
      todaySales: decimalNumber(todaySales[0]?.s ?? 0),
      lowStock: lowStock[0]?.c ?? 0,
      latestSale: latest[0] ? decimalNumber(latest[0].total) : null,
    })
  }))

  router.get('/api/categories', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM product_categories WHERE business_id = ? ORDER BY name', [businessId(req)]))
  }))
  router.post('/api/categories', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'Category name is required' })
    const result = await tx(async (connection) => {
      const inserted = await connection.execute(
        'INSERT INTO product_categories (business_id, name, description) VALUES (?, ?, ?)',
        [bid, name, req.body?.description || null]
      )
      const id = insertId(inserted)
      const rows = await connection.select('SELECT * FROM product_categories WHERE id = ? AND business_id = ?', [id, bid])
      return rows[0]
    })
    res.status(201).json(result)
  }))
  router.put('/api/categories/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    if (!id) return res.status(400).json({ error: 'Invalid category ID' })
    const result = await database.execute(
      'UPDATE product_categories SET name = ?, description = ? WHERE id = ? AND business_id = ?',
      [req.body?.name, req.body?.description || null, id, bid]
    )
    if (!result.affectedRows) return res.status(404).json({ error: 'Category not found' })
    const rows = await database.select('SELECT * FROM product_categories WHERE id = ? AND business_id = ?', [id, bid])
    res.json(rows[0])
  }))
  router.delete('/api/categories/:id', asyncRoute(async (req, res) => {
    const result = await database.execute(
      'DELETE FROM product_categories WHERE id = ? AND business_id = ?',
      [safeId(req.params.id), businessId(req)]
    )
    if (!result.affectedRows) return res.status(404).json({ error: 'Category not found' })
    res.json({ ok: true })
  }))

  router.get('/api/products', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const branchId = validateBranchId(req.query.branchId)
    await assertBranch(database, branchId, bid)
    const rows = branchId === null
      ? await database.select('SELECT * FROM products WHERE business_id = ? ORDER BY created_at DESC', [bid])
      : await database.select(
        `SELECT p.*, COALESCE(bs.quantity, 0) AS branch_quantity
         FROM products p LEFT JOIN branch_stock bs
         ON bs.business_id = p.business_id AND bs.product_id = p.id AND bs.branch_id = ?
         WHERE p.business_id = ? ORDER BY p.created_at DESC`, [branchId, bid])
    res.json(rows.map(({ branch_quantity, ...product }) => ({
      ...product,
      ...(branchId === null ? {} : { stock_quantity: branch_quantity }),
      is_active: bool(product.is_active),
    })))
  }))
  router.post('/api/products/generate-sku', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const sku = `SKU-${crypto.randomBytes(4).toString('hex').toUpperCase()}`
      const exists = await database.select('SELECT id FROM products WHERE business_id = ? AND sku = ? LIMIT 1', [bid, sku])
      if (!exists.length) return res.json({ sku })
    }
    return res.status(503).json({ error: 'Could not generate an available SKU. Retry the request.' })
  }))
  router.post('/api/products', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    if (!String(b.name ?? '').trim() || !String(b.sku ?? '').trim()) return res.status(400).json({ error: 'Name and SKU are required' })
    const costPrice = inputDecimal(b.cost_price ?? 0, 'Cost price')
    const sellingPrice = inputDecimal(b.selling_price ?? 0, 'Selling price')
    const minStock = inputDecimal(b.min_stock_level ?? 5, 'Minimum stock')
    const taxRate = inputDecimal(b.tax_rate ?? 0, 'Tax rate')
    if ([costPrice, sellingPrice, minStock, taxRate].some((value) => decimalCompare(value, 0) < 0)) {
      return res.status(400).json({ error: 'Prices, tax rate and minimum stock cannot be negative' })
    }
    const row = await tx(async (connection) => {
      const categoryId = await assertEntity(connection, 'product_categories', b.category_id, bid, 'Category')
      const supplierId = await assertEntity(connection, 'suppliers', b.supplier_id, bid, 'Supplier')
      const inserted = await connection.execute(
        `INSERT INTO products
          (business_id, category_id, supplier_id, name, sku, barcode, description, cost_price,
           selling_price, stock_quantity, min_stock_level, unit, tax_rate, image_url, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        [bid, categoryId, supplierId, String(b.name).trim(), String(b.sku).trim(), b.barcode || null,
          b.description || null, decimalText(costPrice), decimalText(sellingPrice), decimalText(minStock),
          b.unit || 'pcs', decimalText(taxRate), b.image_url || null, b.is_active === false ? 0 : 1]
      )
      const id = insertId(inserted)
      await audit(connection, bid, 'product.create', 'product', id, { name: b.name })
      const rows = await connection.select('SELECT * FROM products WHERE id = ? AND business_id = ?', [id, bid])
      return rows[0]
    })
    res.status(201).json({ ...row, is_active: bool(row.is_active) })
  }))
  router.put('/api/products/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), b = req.body ?? {}
    if (!id) return res.status(400).json({ error: 'Invalid product ID' })
    const fields = ['name', 'sku', 'barcode', 'description', 'category_id', 'supplier_id', 'cost_price', 'selling_price', 'min_stock_level', 'unit', 'tax_rate', 'image_url', 'is_active']
    const sets = [], values = []
    for (const field of fields) {
      if (b[field] === undefined) continue
      if (field === 'category_id') values.push(await assertEntity(database, 'product_categories', b[field], bid, 'Category'))
      else if (field === 'supplier_id') values.push(await assertEntity(database, 'suppliers', b[field], bid, 'Supplier'))
      else if (['cost_price', 'selling_price', 'min_stock_level', 'tax_rate'].includes(field)) {
        const value = inputDecimal(b[field], field.replaceAll('_', ' '))
        if (decimalCompare(value, 0) < 0) return res.status(400).json({ error: `${field.replaceAll('_', ' ')} cannot be negative` })
        values.push(decimalText(value))
      }
      else values.push(field === 'is_active' ? (b[field] ? 1 : 0) : b[field])
      sets.push(`${field} = ?`)
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' })
    sets.push('updated_at = UTC_TIMESTAMP(3)')
    const result = await database.execute(`UPDATE products SET ${sets.join(', ')} WHERE id = ? AND business_id = ?`, [...values, id, bid])
    if (!result.affectedRows) {
      const rows = await database.select('SELECT id FROM products WHERE id = ? AND business_id = ?', [id, bid])
      if (!rows.length) return res.status(404).json({ error: 'Product not found' })
    }
    const rows = await database.select('SELECT * FROM products WHERE id = ? AND business_id = ?', [id, bid])
    res.json({ ...rows[0], is_active: bool(rows[0].is_active) })
  }))
  for (const [action, active] of [['archive', 0], ['restore', 1]]) {
    router.post(`/api/products/:id/${action}`, asyncRoute(async (req, res) => {
      const bid = businessId(req), id = safeId(req.params.id)
      if (!id) return res.status(400).json({ error: 'Invalid product ID' })
      const result = await tx(async (connection) => {
        const updated = await connection.execute(
          'UPDATE products SET is_active = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
          [active, id, bid]
        )
        if (updated.affectedRows && action === 'archive') await audit(connection, bid, 'product.archive', 'product', id)
        return updated.affectedRows
      })
      if (!result) return res.status(404).json({ error: 'Product not found' })
      res.json({ ok: true })
    }))
  }

  router.get('/api/inventory/movements', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const productId = req.query.productId === undefined ? null : safeId(String(req.query.productId))
    if (req.query.productId !== undefined && !productId) {
      return res.status(400).json({ error: 'Invalid product ID' })
    }
    const rows = productId
      ? await database.select('SELECT * FROM inventory_movements WHERE business_id = ? AND product_id = ? ORDER BY created_at DESC LIMIT 200', [bid, productId])
      : await database.select('SELECT * FROM inventory_movements WHERE business_id = ? ORDER BY created_at DESC LIMIT 200', [bid])
    res.json(rows)
  }))
  router.post('/api/inventory/adjust', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    const productId = safeId(Number(b.productId)), branchId = validateBranchId(b.branchId)
    const quantity = inputDecimal(b.quantity, 'Quantity'), type = String(b.movementType ?? '')
    if (type === 'purchase_reversal') return res.status(400).json({ error: 'Purchase reversals must be created by cancelling the purchase.' })
    if (!productId || !MOVEMENT_TYPES.has(type) || decimalCompare(quantity, 0) <= 0) {
      return res.status(400).json({ error: 'Product, movement type and a positive quantity are required' })
    }
    try {
      const movement = await tx(async (connection) => {
        const result = await recordMovement(connection, bid, branchId, productId, type, decimalText(quantity), null, null, b.notes || null)
        await audit(connection, bid, 'stock.adjust', 'product', productId, { movementType: type, quantity: decimalText(quantity) })
        return result
      })
      res.json({ newQuantity: movement.quantity })
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))

  router.get('/api/customers', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM customers WHERE business_id = ? ORDER BY name', [businessId(req)]))
  }))
  router.post('/api/customers', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    if (!String(b.name ?? '').trim()) return res.status(400).json({ error: 'Customer name is required' })
    const creditLimit = inputDecimal(b.credit_limit ?? 0, 'Credit limit')
    if (decimalCompare(creditLimit, 0) < 0) return res.status(400).json({ error: 'Credit limit cannot be negative' })
    const row = await tx(async (connection) => {
      const inserted = await connection.execute(
        `INSERT INTO customers (business_id, name, phone, email, location, notes, credit_limit)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [bid, String(b.name).trim(), b.phone || null, b.email || null, b.location || null, b.notes || null, decimalText(creditLimit)]
      )
      const rows = await connection.select('SELECT * FROM customers WHERE id = ? AND business_id = ?', [insertId(inserted), bid])
      return rows[0]
    })
    res.status(201).json(row)
  }))
  router.put('/api/customers/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), b = req.body ?? {}
    if (!id) return res.status(400).json({ error: 'Invalid customer ID' })
    const creditLimit = inputDecimal(b.credit_limit ?? 0, 'Credit limit')
    if (decimalCompare(creditLimit, 0) < 0) return res.status(400).json({ error: 'Credit limit cannot be negative' })
    const updated = await database.execute(
      `UPDATE customers SET name = ?, phone = ?, email = ?, location = ?, notes = ?,
       credit_limit = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?`,
      [b.name, b.phone || null, b.email || null, b.location || null, b.notes || null, decimalText(creditLimit), id, bid]
    )
    if (!updated.affectedRows) return res.status(404).json({ error: 'Customer not found' })
    const rows = await database.select('SELECT * FROM customers WHERE id = ? AND business_id = ?', [id, bid])
    res.json(rows[0])
  }))
  router.delete('/api/customers/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    if (!id) return res.status(400).json({ error: 'Invalid customer ID' })
    const outcome = await tx(async (connection) => {
      const customers = await connection.select('SELECT * FROM customers WHERE id = ? AND business_id = ? FOR UPDATE', [id, bid])
      const customer = customers[0]
      if (!customer) return 'missing'
      const [sales, payments] = await Promise.all([
        connection.select('SELECT id FROM sales WHERE business_id = ? AND customer_id = ? LIMIT 1', [bid, id]),
        connection.select('SELECT id FROM customer_payments WHERE business_id = ? AND customer_id = ? LIMIT 1', [bid, id]),
      ])
      if (decimalCompare(customer.outstanding_balance, 0) > 0 || sales.length || payments.length) return 'history'
      await connection.execute('DELETE FROM customers WHERE id = ? AND business_id = ?', [id, bid])
      return 'deleted'
    })
    if (outcome === 'missing') return res.status(404).json({ error: 'Customer not found' })
    if (outcome === 'history') return res.status(409).json({ error: 'Customers with balances or financial history cannot be deleted.' })
    res.json({ ok: true })
  }))

  router.post('/api/customers/:id/repay', asyncRoute(async (req, res) => {
    const bid = businessId(req), customerId = safeId(req.params.id), body = req.body ?? {}
    const amount = body.amount, method = body.method ?? 'cash'
    const reference = body.reference == null ? null : typeof body.reference === 'string' ? body.reference.trim() : ''
    const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : ''
    if (!customerId) return res.status(400).json({ error: 'Invalid customer ID.' })
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Repayment amount must be a positive valid number.' })
    if (!PAYMENT_METHODS.has(method)) return res.status(400).json({ error: 'A valid repayment method is required.' })
    if (reference === '' && body.reference != null) return res.status(400).json({ error: 'Repayment reference must be text.' })
    if (reference !== null && reference.length > 200) return res.status(400).json({ error: 'Repayment reference is too long.' })
    if (!idempotencyKey || idempotencyKey.length > 200) return res.status(400).json({ error: 'A valid repayment idempotency key is required.' })

    try {
      const result = await tx(async (connection) => {
        const customers = await connection.select('SELECT * FROM customers WHERE id = ? AND business_id = ? FOR UPDATE', [customerId, bid])
        const customer = customers[0]
        if (!customer) return { notFound: true }
        const previousRows = await connection.select(
          'SELECT * FROM customer_payments WHERE business_id = ? AND idempotency_key = ? LIMIT 1',
          [bid, idempotencyKey]
        )
        const previous = previousRows[0]
        if (previous) {
          if (String(previous.customer_id) !== String(customerId) || decimalCompare(previous.amount, amount) !== 0
            || previous.method !== method || previous.reference !== reference) return { conflict: true }
          const allocations = await connection.select(
            `SELECT sale_id AS saleId, opening_balance_id AS openingBalanceId, amount
             FROM customer_payment_allocations
             WHERE business_id = ? AND customer_payment_id = ? ORDER BY id`,
            [bid, previous.id]
          )
          return {
            paymentId: previous.id,
            allocations: allocations.map((allocation) => ({ ...allocation, amount: decimalNumber(allocation.amount) })),
            deduplicated: true,
          }
        }

        const sales = (await connection.select(
          `SELECT id, total, amount_paid, outstanding_balance, payment_status
           FROM sales WHERE business_id = ? AND customer_id = ? AND status != 'voided'
           ORDER BY sale_date, id FOR UPDATE`,
          [bid, customerId]
        )).map((sale) => ({
          ...sale,
          total: decimal(sale.total),
          amountPaid: decimal(sale.amount_paid),
          outstanding: decimal(sale.outstanding_balance),
        }))
        const openingRows = await connection.select(
          'SELECT id, remaining_balance FROM customer_opening_balances WHERE business_id = ? AND customer_id = ? FOR UPDATE',
          [bid, customerId]
        )
        const opening = openingRows[0] ?? null
        const openingOutstanding = decimal(opening?.remaining_balance ?? 0)
        const customerBalance = decimal(customer.outstanding_balance)
        if (decimalCompare(customerBalance, 0) < 0 || decimalCompare(openingOutstanding, 0) < 0
          || sales.some((sale) => decimalCompare(sale.outstanding, 0) < 0
            || decimalCompare(sale.outstanding, sale.total) > 0)) {
          throw new Error('Customer credit ledger is invalid')
        }
        const ledgerBalance = decimalAdd(decimalSum(sales.map((sale) => sale.outstanding)), openingOutstanding)
        if (sales.some((sale) => decimalCompare(sale.total, 0) < 0 || decimalCompare(sale.amountPaid, 0) < 0
          || decimalCompare(sale.total, decimalAdd(sale.amountPaid, sale.outstanding)) !== 0
          || sale.payment_status !== (decimalCompare(sale.outstanding, 0) === 0
            ? 'paid' : decimalCompare(sale.amountPaid, 0) > 0 ? 'partial' : 'unpaid'))) {
          throw new Error('Customer sale balances are invalid')
        }
        if (decimalCompare(customerBalance, ledgerBalance) !== 0) {
          throw new Error('Customer balance does not match the credit ledger; manual reconciliation is required.')
        }
        if (decimalCompare(amount, customerBalance) > 0) throw new Error('Payment exceeds outstanding balance')

        const acceptedAmount = decimalMin(amount, customerBalance)
        const inserted = await connection.execute(
          `INSERT INTO customer_payments (business_id, customer_id, amount, method, reference, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [bid, customerId, decimalText(acceptedAmount), method, reference, idempotencyKey]
        )
        const paymentId = insertId(inserted), allocations = []
        let remaining = acceptedAmount
        for (const sale of sales) {
          if (decimalCompare(remaining, 0) <= 0) break
          const allocation = decimalMin(remaining, sale.outstanding)
          if (decimalCompare(allocation, 0) <= 0) continue
          const outstanding = decimalSubtract(sale.outstanding, allocation)
          const amountPaid = decimalSubtract(sale.total, outstanding)
          const status = decimalCompare(outstanding, 0) === 0 ? 'paid' : decimalCompare(amountPaid, 0) > 0 ? 'partial' : 'unpaid'
          await connection.execute(
            `UPDATE sales SET amount_paid = ?, outstanding_balance = ?, payment_status = ?
             WHERE id = ? AND business_id = ? AND customer_id = ?`,
            [decimalText(amountPaid), decimalText(outstanding), status, sale.id, bid, customerId]
          )
          await connection.execute(
            `INSERT INTO customer_payment_allocations
              (business_id, customer_id, customer_payment_id, sale_id, amount)
             VALUES (?, ?, ?, ?, ?)`,
            [bid, customerId, paymentId, sale.id, decimalText(allocation)]
          )
          allocations.push({ saleId: sale.id, openingBalanceId: null, amount: allocation })
          remaining = decimalSubtract(remaining, allocation)
        }
        if (decimalCompare(remaining, 0) > 0) {
          if (!opening || decimalCompare(remaining, openingOutstanding) > 0) throw new Error('Repayment could not be fully allocated to outstanding balances')
          const allocation = decimalMin(remaining, openingOutstanding)
          const openingRemaining = decimalMax(0, decimalSubtract(openingOutstanding, allocation))
          await connection.execute(
            `UPDATE customer_opening_balances SET remaining_balance = ?, updated_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND business_id = ? AND customer_id = ?`,
            [decimalText(openingRemaining), opening.id, bid, customerId]
          )
          await connection.execute(
            `INSERT INTO customer_payment_allocations
              (business_id, customer_id, customer_payment_id, opening_balance_id, amount)
             VALUES (?, ?, ?, ?, ?)`,
            [bid, customerId, paymentId, opening.id, decimalText(allocation)]
          )
          allocations.push({ saleId: null, openingBalanceId: opening.id, amount: allocation })
          remaining = decimalSubtract(remaining, allocation)
        }
        if (decimalCompare(remaining, 0) !== 0
          || decimalCompare(decimalSum(allocations.map((allocation) => allocation.amount)), acceptedAmount) !== 0) {
          throw new Error('Repayment allocations do not match the recorded payment')
        }
        const remainingSales = await connection.select(
          `SELECT COALESCE(SUM(outstanding_balance), 0) AS balance FROM sales
           WHERE business_id = ? AND customer_id = ? AND status != 'voided'`,
          [bid, customerId]
        )
        let remainingOpening = 0
        if (opening) {
          const balances = await connection.select(
            'SELECT remaining_balance FROM customer_opening_balances WHERE id = ? AND business_id = ?',
            [opening.id, bid]
          )
          remainingOpening = decimal(balances[0]?.remaining_balance ?? 0)
        }
        const balance = decimalAdd(remainingSales[0]?.balance ?? 0, remainingOpening)
        if (decimalCompare(decimalSubtract(customerBalance, acceptedAmount), balance) !== 0) {
          throw new Error('Repayment allocation did not reconcile the customer balance')
        }
        await connection.execute(
          'UPDATE customers SET outstanding_balance = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
          [decimalText(balance), customerId, bid]
        )
        await audit(connection, bid, 'customer.repay', 'customer_payments', paymentId, {
          amount: decimalText(acceptedAmount),
          allocations: allocations.map((allocation) => ({ ...allocation, amount: decimalText(allocation.amount) })),
          reference,
        })
        return {
          paymentId,
          allocations: allocations.map((allocation) => ({ ...allocation, amount: decimalNumber(allocation.amount) })),
          deduplicated: false,
        }
      })
      if (result.notFound) return res.status(404).json({ error: 'Customer not found.' })
      if (result.conflict) return res.status(409).json({ error: 'Repayment idempotency key was already used for a different request.' })
      return res.json({ ok: true, ...result })
    } catch (error) {
      return res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))

  router.get('/api/suppliers', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM suppliers WHERE business_id = ? ORDER BY business_name', [businessId(req)]))
  }))
  router.post('/api/suppliers', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}, name = String(b.business_name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'Business name is required' })
    const row = await tx(async (connection) => {
      const inserted = await connection.execute(
        `INSERT INTO suppliers (business_id, business_name, contact_person, phone, email, location, payment_terms, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [bid, name, b.contact_person || null, b.phone || null, b.email || null, b.location || null, b.payment_terms || null, b.notes || null]
      )
      const rows = await connection.select('SELECT * FROM suppliers WHERE id = ? AND business_id = ?', [insertId(inserted), bid])
      return rows[0]
    })
    res.status(201).json(row)
  }))
  router.put('/api/suppliers/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), b = req.body ?? {}
    if (!id) return res.status(400).json({ error: 'Invalid supplier ID' })
    const updated = await database.execute(
      `UPDATE suppliers SET business_name = ?, contact_person = ?, phone = ?, email = ?, location = ?,
       payment_terms = ?, notes = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?`,
      [b.business_name, b.contact_person || null, b.phone || null, b.email || null, b.location || null,
        b.payment_terms || null, b.notes || null, id, bid]
    )
    if (!updated.affectedRows) return res.status(404).json({ error: 'Supplier not found' })
    const rows = await database.select('SELECT * FROM suppliers WHERE id = ? AND business_id = ?', [id, bid])
    res.json(rows[0])
  }))
  router.delete('/api/suppliers/:id', asyncRoute(async (req, res) => {
    const result = await database.execute(
      'DELETE FROM suppliers WHERE id = ? AND business_id = ?',
      [safeId(req.params.id), businessId(req)]
    )
    if (!result.affectedRows) return res.status(404).json({ error: 'Supplier not found' })
    res.json({ ok: true })
  }))

  router.get('/api/purchases', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM purchases WHERE business_id = ? ORDER BY created_at DESC', [businessId(req)]))
  }))
  router.get('/api/purchases/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    if (!id) return res.status(404).json({ error: 'Purchase not found' })
    const purchases = await database.select('SELECT * FROM purchases WHERE id = ? AND business_id = ?', [id, bid])
    const purchase = purchases[0]
    if (!purchase) return res.status(404).json({ error: 'Purchase not found' })
    const [items, reversals] = await Promise.all([
      database.select(
        `SELECT item.*, product.name AS product_name FROM purchase_items AS item
         JOIN products AS product ON product.id = item.product_id AND product.business_id = item.business_id
         WHERE item.purchase_id = ? AND item.business_id = ?`,
        [id, bid]
      ),
      database.select(
        `SELECT id, product_id, branch_id, quantity, reversal_of_movement_id, notes, created_at
         FROM inventory_movements WHERE business_id = ? AND reference_type = 'purchase_reversal'
           AND reference_id = ? ORDER BY id`,
        [bid, id]
      ),
    ])
    res.json({ purchase, items, reversals })
  }))
  router.post('/api/purchases', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    const reference = typeof b.purchase_reference === 'string' ? b.purchase_reference.trim() : ''
    if (!reference) return res.status(400).json({ error: 'Purchase reference is required' })
    if (!Array.isArray(b.items) || b.items.length === 0) return res.status(400).json({ error: 'Add at least one item' })
    if (b.payment_status !== undefined && b.payment_status !== 'unpaid') return res.status(400).json({ error: 'Purchase payments are not supported; new purchases must remain unpaid.' })
    if (b.amount_paid !== undefined && decimalCompare(inputDecimal(b.amount_paid, 'Purchase payment'), 0) !== 0) {
      return res.status(400).json({ error: 'Purchase payments are not supported.' })
    }
    try {
      const purchaseId = await tx(async (connection) => {
        const branchId = validateBranchId(b.branch_id)
        await assertBranch(connection, branchId, bid)
        const supplierId = await assertEntity(connection, 'suppliers', b.supplier_id, bid, 'Supplier')
        const requested = b.items.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid purchase item')
          const productId = safeId(Number(item.product_id))
          const quantity = decimal(item.quantity), costPrice = decimal(item.cost_price)
          if (!productId || decimalCompare(quantity, 0) <= 0 || decimalCompare(costPrice, 0) < 0) {
            throw new Error('Purchase items require a valid product, positive quantity and non-negative cost.')
          }
          return { productId, quantity, costPrice }
        })
        const lockIds = [...new Set(requested.map((item) => item.productId))].sort((a, b) => a - b)
        const locked = new Map()
        for (const productId of lockIds) {
          const products = await connection.select(
            'SELECT id, cost_price FROM products WHERE id = ? AND business_id = ? FOR UPDATE',
            [productId, bid]
          )
          if (!products[0]) throw new Error('Product not found')
          locked.set(productId, products[0])
        }
        const costsByProduct = new Map()
        const items = requested.map((item) => {
          const product = locked.get(item.productId)
          const previousCost = costsByProduct.has(item.productId) ? costsByProduct.get(item.productId) : decimal(product.cost_price)
          if (decimalCompare(previousCost, 0) < 0) throw new Error(`Product ${item.productId} has an invalid cost price`)
          costsByProduct.set(item.productId, item.costPrice)
          return { ...item, previousCost, lineTotal: decimalMultiply(item.quantity, item.costPrice) }
        })
        const total = decimalSum(items.map((item) => item.lineTotal))
        const inserted = await connection.execute(
          `INSERT INTO purchases
            (business_id, branch_id, supplier_id, purchase_reference, invoice_reference, status,
             payment_status, total_amount, received_date)
           VALUES (?, ?, ?, ?, ?, 'received', 'unpaid', ?, ?)`,
          [bid, branchId, supplierId, reference, b.invoice_reference || null, decimalText(total), b.received_date || null]
        )
        const id = insertId(inserted)
        for (const item of items) {
          await connection.execute(
            `INSERT INTO purchase_items
              (business_id, purchase_id, product_id, quantity, cost_price, previous_cost_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [bid, id, item.productId, decimalText(item.quantity), decimalText(item.costPrice),
              decimalText(item.previousCost), decimalText(item.lineTotal)]
          )
          await recordMovement(connection, bid, branchId, item.productId, 'received', decimalText(item.quantity),
            'purchase', id, `Purchase ${reference}`)
          await connection.execute(
            'UPDATE products SET cost_price = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
            [decimalText(item.costPrice), item.productId, bid]
          )
        }
        await audit(connection, bid, 'purchase.create', 'purchase', id, { reference, total: decimalText(total) })
        return id
      })
      res.status(201).json({ purchaseId })
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))

  const cancelPurchase = asyncRoute(async (req, res) => {
    const bid = businessId(req), purchaseId = safeId(req.params.id)
    if (!purchaseId) return res.status(400).json({ error: 'Invalid purchase ID.' })
    const suppliedReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
    if (req.method === 'POST' && (!suppliedReason || suppliedReason.length > 500)) {
      return res.status(400).json({ error: 'A cancellation reason of 1–500 characters is required.' })
    }
    const reason = suppliedReason || 'Cancelled through the purchase deletion endpoint.'
    try {
      const result = await tx(async (connection) => {
        const purchases = await connection.select(
          'SELECT * FROM purchases WHERE id = ? AND business_id = ? FOR UPDATE',
          [purchaseId, bid]
        )
        const purchase = purchases[0]
        if (!purchase) return { kind: 'notFound' }
        if (purchase.status === 'cancelled') return { kind: 'alreadyCancelled' }
        if (purchase.status !== 'received') return { kind: 'invalidStatus' }
        if (purchase.payment_status !== 'unpaid' || decimalCompare(purchase.amount_paid, 0) !== 0) return { kind: 'hasPayments' }
        const [items, movements] = await Promise.all([
          connection.select(
            `SELECT id, product_id, quantity, cost_price, previous_cost_price FROM purchase_items
             WHERE purchase_id = ? AND business_id = ? ORDER BY id FOR UPDATE`,
            [purchaseId, bid]
          ),
          connection.select(
            `SELECT id, branch_id, product_id, movement_type, quantity FROM inventory_movements
             WHERE business_id = ? AND reference_type = 'purchase' AND reference_id = ? ORDER BY id FOR UPDATE`,
            [bid, purchaseId]
          ),
        ])
        if (!items.length || !movements.length || movements.some((movement) => movement.movement_type !== 'received')) {
          return { kind: 'ledgerMismatch' }
        }
        const key = (productId, branchId) => `${productId}:${branchId ?? 'null'}`
        const expected = new Map(), recorded = new Map()
        for (const item of items) {
          const value = decimal(item.quantity), movementKey = key(item.product_id, purchase.branch_id)
          if (decimalCompare(value, 0) <= 0) return { kind: 'ledgerMismatch' }
          expected.set(movementKey, decimalAdd(expected.get(movementKey) ?? 0, value))
        }
        for (const movement of movements) {
          const value = decimal(movement.quantity), movementKey = key(movement.product_id, movement.branch_id)
          if (movement.branch_id !== purchase.branch_id || decimalCompare(value, 0) <= 0) return { kind: 'ledgerMismatch' }
          recorded.set(movementKey, decimalAdd(recorded.get(movementKey) ?? 0, value))
        }
        const expectedEntries = [...expected]
        if (expected.size !== recorded.size || expectedEntries.some(([movementKey, value]) =>
          !recorded.has(movementKey) || decimalCompare(value, recorded.get(movementKey)) !== 0)) {
          return { kind: 'ledgerMismatch' }
        }
        const products = new Map()
        for (const movementKey of expected.keys()) {
          const id = safeId(Number(movementKey.split(':')[0]))
          if (!products.has(id)) products.set(id, decimal(0))
          products.set(id, decimalAdd(products.get(id), expected.get(movementKey)))
        }
        const currentProducts = new Map()
        for (const productId of [...products.keys()].sort((a, b) => a - b)) {
          const rows = await connection.select(
            'SELECT id, name, stock_quantity, cost_price FROM products WHERE id = ? AND business_id = ? FOR UPDATE',
            [productId, bid]
          )
          const product = rows[0], quantity = products.get(productId)
          if (!product || decimalCompare(product.stock_quantity, quantity) < 0) return { kind: 'insufficientStock', product: product?.name ?? `Product ${productId}` }
          if (purchase.branch_id) {
            const branchRows = await connection.select(
              'SELECT quantity FROM branch_stock WHERE business_id = ? AND branch_id = ? AND product_id = ? FOR UPDATE',
              [bid, purchase.branch_id, productId]
            )
            if (!branchRows[0] || decimalCompare(branchRows[0].quantity, quantity) < 0) return { kind: 'insufficientBranchStock', product: product.name }
          }
          currentProducts.set(productId, product)
        }
        const costUpdates = new Map()
        for (const [productId, product] of currentProducts) {
          const previousCosts = await connection.select(
            `SELECT item.cost_price FROM purchase_items AS item
             JOIN purchases AS purchase ON purchase.id = item.purchase_id AND purchase.business_id = item.business_id
             WHERE purchase.business_id = ? AND item.product_id = ?
             ORDER BY purchase.id DESC, item.id DESC LIMIT 1`,
            [bid, productId]
          )
          const currentCost = decimal(product.cost_price), latestCost = decimal(previousCosts[0]?.cost_price ?? 0)
          if (!previousCosts[0] || decimalCompare(currentCost, latestCost) !== 0) continue
          const activeCosts = await connection.select(
            `SELECT item.cost_price FROM purchase_items AS item
             JOIN purchases AS purchase ON purchase.id = item.purchase_id AND purchase.business_id = item.business_id
             WHERE purchase.business_id = ? AND item.product_id = ? AND purchase.status != 'cancelled'
               AND purchase.id != ? ORDER BY purchase.id DESC, item.id DESC LIMIT 1`,
            [bid, productId, purchaseId]
          )
          if (activeCosts[0]) {
            costUpdates.set(productId, decimal(activeCosts[0].cost_price))
            continue
          }
          const legacy = await connection.select(
            `SELECT 1 FROM purchase_items AS item
             JOIN purchases AS purchase ON purchase.id = item.purchase_id AND purchase.business_id = item.business_id
             WHERE purchase.business_id = ? AND item.product_id = ? AND item.previous_cost_price IS NULL LIMIT 1`,
            [bid, productId]
          )
          const baseline = await connection.select(
            `SELECT item.previous_cost_price AS cost_price FROM purchase_items AS item
             JOIN purchases AS purchase ON purchase.id = item.purchase_id AND purchase.business_id = item.business_id
             WHERE purchase.business_id = ? AND item.product_id = ? AND item.previous_cost_price IS NOT NULL
             ORDER BY purchase.id, item.id LIMIT 1`,
            [bid, productId]
          )
          if (legacy.length || !baseline.length) {
            return { kind: 'costConflict', product: product.name }
          }
          costUpdates.set(productId, decimal(baseline[0].cost_price))
        }

        const reversalReference = `PUR-REV-${purchase.id}`, reversalItems = []
        for (const movement of movements) {
          const notes = `${reversalReference} reverses ${purchase.purchase_reference}; reason: ${reason}`
          const reversal = await recordMovement(
            connection, bid, movement.branch_id, movement.product_id, 'purchase_reversal',
            decimalText(movement.quantity), 'purchase_reversal', purchase.id, notes, movement.id
          )
          reversalItems.push({
            productId: movement.product_id,
            branchId: movement.branch_id,
            originalMovementId: movement.id,
            reversalMovementId: reversal.movementId,
            quantity: decimalNumber(movement.quantity),
          })
        }
        const cancelled = await connection.execute(
          `UPDATE purchases SET status = 'cancelled', updated_at = UTC_TIMESTAMP(3)
           WHERE id = ? AND business_id = ? AND status = 'received'`,
          [purchaseId, bid]
        )
        if (cancelled.affectedRows !== 1) throw new Error('Purchase status changed while cancelling')
        for (const [productId, costPrice] of costUpdates) {
          await connection.execute(
            'UPDATE products SET cost_price = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
            [decimalText(costPrice), productId, bid]
          )
        }
        await audit(connection, bid, 'purchase.cancel', 'purchase', purchaseId, {
          originalReference: purchase.purchase_reference,
          reversalReference,
          reason,
          actorUserId: req.session.user_id,
          reversalItems,
        })
        return { kind: 'ok', purchaseId, reversalReference, reversalItems }
      })
      if (result.kind === 'notFound') return res.status(404).json({ error: 'Purchase not found.' })
      if (result.kind === 'alreadyCancelled') return res.status(409).json({ error: 'Purchase is already cancelled.' })
      if (result.kind === 'invalidStatus') return res.status(409).json({ error: 'Only received purchases can be cancelled.' })
      if (result.kind === 'hasPayments') return res.status(409).json({ error: 'Paid or partially paid purchases cannot be cancelled; reconcile supplier payments first.' })
      if (result.kind === 'ledgerMismatch') return res.status(409).json({ error: 'Purchase items do not match their recorded stock receipts; manual reconciliation is required.' })
      if (result.kind === 'insufficientStock') return res.status(409).json({ error: `Cannot reverse purchase: insufficient current stock for ${result.product}.` })
      if (result.kind === 'insufficientBranchStock') return res.status(409).json({ error: `Cannot reverse purchase: insufficient stock at the purchase branch for ${result.product}.` })
      if (result.kind === 'costConflict') return res.status(409).json({ error: `Cannot safely restore the product cost for ${result.product}; legacy cost history is incomplete.` })
      return res.json({ ok: true, ...result })
    } catch (error) {
      return res.status(400).json({ error: publicErrorMessage(error) })
    }
  })
  router.post('/api/purchases/:id/cancel', cancelPurchase)
  router.delete('/api/purchases/:id', cancelPurchase)

  router.get('/api/expense-categories', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM expense_categories WHERE business_id = ? ORDER BY name', [businessId(req)]))
  }))
  router.post('/api/expense-categories', asyncRoute(async (req, res) => {
    const bid = businessId(req), name = String(req.body?.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'Name required' })
    const row = await tx(async (connection) => {
      await connection.execute(
        'INSERT INTO expense_categories (business_id, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)',
        [bid, name]
      )
      const rows = await connection.select('SELECT * FROM expense_categories WHERE business_id = ? AND name = ?', [bid, name])
      return rows[0]
    })
    res.status(201).json(row)
  }))
  router.get('/api/expenses', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM expenses WHERE business_id = ? ORDER BY expense_date DESC', [businessId(req)]))
  }))
  router.post('/api/expenses', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    const description = String(b.description ?? '').trim(), amount = inputDecimal(b.amount, 'Expense amount')
    if (!description || decimalCompare(amount, 0) <= 0) return res.status(400).json({ error: 'Description and a positive amount are required' })
    try {
      const row = await tx(async (connection) => {
        const branchId = validateBranchId(b.branch_id)
        await assertBranch(connection, branchId, bid)
        let categoryId = b.category_id || null
        if (typeof categoryId === 'string' && categoryId.startsWith('new:')) {
          const name = categoryId.slice(4).trim()
          if (!name) throw new Error('Expense category name is required')
          await connection.execute(
            'INSERT INTO expense_categories (business_id, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)',
            [bid, name]
          )
          const categories = await connection.select('SELECT id FROM expense_categories WHERE business_id = ? AND name = ?', [bid, name])
          categoryId = categories[0]?.id
        } else {
          categoryId = await assertEntity(connection, 'expense_categories', categoryId, bid, 'Expense category')
        }
        const inserted = await connection.execute(
          `INSERT INTO expenses (business_id, branch_id, category_id, description, amount, payment_method, expense_date)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [bid, branchId, categoryId, description, decimalText(amount), b.payment_method || 'cash', b.expense_date || now().toISOString().slice(0, 10)]
        )
        const rows = await connection.select('SELECT * FROM expenses WHERE id = ? AND business_id = ?', [insertId(inserted), bid])
        return rows[0]
      })
      res.status(201).json(row)
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))
  router.put('/api/expenses/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), b = req.body ?? {}
    if (!id) return res.status(400).json({ error: 'Invalid expense ID' })
    try {
      const amount = inputDecimal(b.amount, 'Expense amount')
      if (decimalCompare(amount, 0) <= 0) return res.status(400).json({ error: 'Expense amount must be positive' })
      const categoryId = await assertEntity(database, 'expense_categories', b.category_id, bid, 'Expense category')
      const result = await database.execute(
        `UPDATE expenses SET description = ?, category_id = ?, amount = ?, payment_method = ?, expense_date = ?
         WHERE id = ? AND business_id = ?`,
        [b.description, categoryId, decimalText(amount), b.payment_method || 'cash', b.expense_date, id, bid]
      )
      if (!result.affectedRows) return res.status(404).json({ error: 'Expense not found' })
      const rows = await database.select('SELECT * FROM expenses WHERE id = ? AND business_id = ?', [id, bid])
      res.json(rows[0])
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))
  router.delete('/api/expenses/:id', asyncRoute(async (req, res) => {
    const result = await database.execute('DELETE FROM expenses WHERE id = ? AND business_id = ?', [safeId(req.params.id), businessId(req)])
    if (!result.affectedRows) return res.status(404).json({ error: 'Expense not found' })
    res.json({ ok: true })
  }))

  router.get('/api/employees', asyncRoute(async (req, res) => {
    res.json(await database.select('SELECT * FROM business_members WHERE business_id = ? ORDER BY created_at', [businessId(req)]))
  }))
  router.post('/api/employees', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    const email = String(b.email ?? '').trim().toLowerCase(), role = b.role || 'cashier'
    if (!email) return res.status(400).json({ error: 'Email is required' })
    if (!ASSIGNABLE_ROLES.has(role)) return res.status(400).json({ error: 'Invalid employee role' })
    try {
      const row = await tx(async (connection) => {
        const users = await connection.select('SELECT id FROM users WHERE email = ? LIMIT 1', [email])
        const inserted = await connection.execute(
          `INSERT INTO business_members (business_id, user_id, email, full_name, role, status)
           VALUES (?, ?, ?, ?, ?, 'invited')`,
          [bid, users[0]?.id ?? null, email, b.full_name || null, role]
        )
        const rows = await connection.select('SELECT * FROM business_members WHERE id = ? AND business_id = ?', [insertId(inserted), bid])
        return rows[0]
      })
      res.status(201).json(row)
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))
  router.put('/api/employees/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), role = req.body?.role
    if (!ASSIGNABLE_ROLES.has(role)) return res.status(400).json({ error: 'Invalid employee role' })
    const outcome = await tx(async (connection) => {
      const rows = await connection.select('SELECT * FROM business_members WHERE id = ? AND business_id = ? FOR UPDATE', [id, bid])
      const member = rows[0]
      if (!member) return 'missing'
      if (member.role === 'owner') return 'owner'
      await connection.execute('UPDATE business_members SET role = ? WHERE id = ? AND business_id = ?', [role, id, bid])
      return 'updated'
    })
    if (outcome === 'missing') return res.status(404).json({ error: 'Employee not found' })
    if (outcome === 'owner') return res.status(400).json({ error: 'The owner role cannot be changed' })
    const rows = await database.select('SELECT * FROM business_members WHERE id = ? AND business_id = ?', [id, bid])
    res.json(rows[0])
  }))
  router.post('/api/employees/:id/toggle-status', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    const result = await tx(async (connection) => {
      const rows = await connection.select('SELECT * FROM business_members WHERE id = ? AND business_id = ? FOR UPDATE', [id, bid])
      const member = rows[0]
      if (!member) return { kind: 'missing' }
      if (member.role === 'owner') return { kind: 'owner' }
      const status = member.status === 'active' ? 'suspended' : 'active'
      await connection.execute('UPDATE business_members SET status = ? WHERE id = ? AND business_id = ?', [status, id, bid])
      return { kind: 'updated', status }
    })
    if (result.kind === 'missing') return res.status(404).json({ error: 'Employee not found' })
    if (result.kind === 'owner') return res.status(400).json({ error: 'The owner cannot be suspended' })
    res.json({ ok: true, status: result.status })
  }))

  router.get('/api/branches', asyncRoute(async (req, res) => {
    const rows = await database.select('SELECT * FROM branches WHERE business_id = ? ORDER BY created_at', [businessId(req)])
    res.json(rows.map((branch) => ({ ...branch, is_default: bool(branch.is_default), is_active: bool(branch.is_active) })))
  }))
  router.post('/api/branches', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}, name = String(b.name ?? '').trim()
    if (!name) return res.status(400).json({ error: 'Branch name is required' })
    const branch = await tx(async (connection) => {
      await connection.select('SELECT id FROM businesses WHERE id = ? FOR UPDATE', [bid])
      const count = await connection.select('SELECT COUNT(*) AS c FROM branches WHERE business_id = ?', [bid])
      const inserted = await connection.execute(
        'INSERT INTO branches (business_id, name, location, phone, is_default) VALUES (?, ?, ?, ?, ?)',
        [bid, name, b.location || null, b.phone || null, Number(count[0]?.c) === 0 ? 1 : 0]
      )
      const rows = await connection.select('SELECT * FROM branches WHERE id = ? AND business_id = ?', [insertId(inserted), bid])
      return rows[0]
    })
    res.status(201).json({ ...branch, is_default: bool(branch.is_default), is_active: bool(branch.is_active) })
  }))
  router.put('/api/branches/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id), b = req.body ?? {}
    const result = await database.execute(
      'UPDATE branches SET name = ?, location = ?, phone = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?',
      [b.name, b.location || null, b.phone || null, id, bid]
    )
    if (!result.affectedRows) return res.status(404).json({ error: 'Branch not found' })
    const rows = await database.select('SELECT * FROM branches WHERE id = ? AND business_id = ?', [id, bid])
    res.json({ ...rows[0], is_default: bool(rows[0].is_default), is_active: bool(rows[0].is_active) })
  }))
  router.post('/api/branches/:id/toggle', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    const result = await tx(async (connection) => {
      const rows = await connection.select('SELECT * FROM branches WHERE id = ? AND business_id = ? FOR UPDATE', [id, bid])
      const branch = rows[0]
      if (!branch) return 'missing'
      if (bool(branch.is_default)) return 'default'
      await connection.execute('UPDATE branches SET is_active = ? WHERE id = ? AND business_id = ?', [bool(branch.is_active) ? 0 : 1, id, bid])
      return 'updated'
    })
    if (result === 'missing') return res.status(404).json({ error: 'Branch not found' })
    if (result === 'default') return res.status(400).json({ error: 'The default branch cannot be deactivated' })
    res.json({ ok: true })
  }))
  router.put('/api/settings/business', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    await database.execute(
      `UPDATE businesses SET name = ?, phone = ?, email = ?, location = ?, currency = ?, tax_pin = ?,
       receipt_footer = ?, allow_negative_stock = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
      [b.name, b.phone || null, b.email || null, b.location || null, b.currency || 'KES', b.tax_pin || null,
        b.receipt_footer || null, b.allow_negative_stock ? 1 : 0, bid]
    )
    const rows = await database.select('SELECT * FROM businesses WHERE id = ?', [bid])
    res.json({ ...rows[0], allow_negative_stock: bool(rows[0]?.allow_negative_stock) })
  }))
  router.put('/api/settings/profile', asyncRoute(async (req, res) => {
    const bid = businessId(req), { full_name, phone } = req.body ?? {}
    await database.execute(
      'UPDATE business_members SET full_name = ?, phone = ? WHERE business_id = ? AND user_id = ? AND role = ?',
      [full_name, phone || null, bid, req.session.user_id, 'owner']
    )
    res.json({ ok: true })
  }))
  router.get('/api/notifications', asyncRoute(async (req, res) => {
    const rows = await database.select('SELECT * FROM notifications WHERE business_id = ? ORDER BY created_at DESC LIMIT 20', [businessId(req)])
    res.json(rows.map((notification) => ({ ...notification, is_read: bool(notification.is_read) })))
  }))
  router.post('/api/notifications/read-all', asyncRoute(async (req, res) => {
    await database.execute('UPDATE notifications SET is_read = 1 WHERE business_id = ? AND is_read = 0', [businessId(req)])
    res.json({ ok: true })
  }))

  router.get('/api/sales', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const customerId = req.query.customerId == null ? null : safeId(req.query.customerId)
    if (req.query.customerId != null && !customerId) return res.status(400).json({error:'Invalid customer ID'})
    if (customerId !== null) await assertEntity(database, 'customers', customerId, bid, 'Customer')
    res.json(await database.select(
      `SELECT * FROM sales WHERE business_id = ?${customerId === null ? '' : ' AND customer_id = ?'} ORDER BY sale_date DESC LIMIT 200`,
      customerId === null ? [bid] : [bid, customerId]))
  }))
  router.get('/api/sales/:id', asyncRoute(async (req, res) => {
    const bid = businessId(req), id = safeId(req.params.id)
    if (!id) return res.status(404).json({ error: 'Sale not found' })
    const sales = await database.select('SELECT * FROM sales WHERE id = ? AND business_id = ?', [id, bid])
    const sale = sales[0]
    if (!sale) return res.status(404).json({ error: 'Sale not found' })
    const [items, payments] = await Promise.all([
      database.select('SELECT * FROM sale_items WHERE sale_id = ? AND business_id = ?', [id, bid]),
      database.select('SELECT * FROM sale_payments WHERE sale_id = ?', [id]),
    ])
    res.json({ sale, items, payments })
  }))
  router.post('/api/sales/checkout', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
    const { branchId: rawBranchId, customerId: rawCustomerId, items, payments: submittedPayments, discountTotal, idempotencyKey } = body
    const branchId = validateBranchId(rawBranchId)
    const customerId = rawCustomerId == null || rawCustomerId === '' ? null : safeId(Number(rawCustomerId))
    if (rawCustomerId && !customerId) return res.status(400).json({ error: 'Customer not found' })
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Cart is empty' })
    const payments = submittedPayments ?? []
    if (!Array.isArray(payments)) return res.status(400).json({ error: 'Payments must be an array.' })
    const validatedPayments = []
    for (const payment of payments) {
      if (!payment || typeof payment !== 'object' || Array.isArray(payment)) return res.status(400).json({ error: 'Invalid payment entry.' })
      const method = String(payment.method ?? '').trim(), amount = inputDecimal(payment.amount, 'Payment amount')
      const reference = payment.reference == null ? null : String(payment.reference).trim()
      if (!PAYMENT_METHODS.has(method)) return res.status(400).json({ error: 'A valid payment method is required.' })
      if (decimalCompare(amount, 0) <= 0) return res.status(400).json({ error: 'Payment amounts must be positive valid numbers.' })
      if ('status' in payment || 'payment_status' in payment) return res.status(400).json({ error: 'Payment status is determined by the server.' })
      if (reference && reference.length > 200) return res.status(400).json({ error: 'Payment reference is too long.' })
      validatedPayments.push({ method, amount, reference })
    }
    if (idempotencyKey != null && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 191)) {
      return res.status(400).json({ error: 'Invalid sale idempotency key.' })
    }

    try {
      const result = await tx(async (connection) => {
        await assertBranch(connection, branchId, bid)
        if (customerId !== null) await assertEntity(connection, 'customers', customerId, bid, 'Customer')
        await connection.select('SELECT id FROM businesses WHERE id = ? FOR UPDATE', [bid])
        if (idempotencyKey) {
          const previous = await connection.select(
            'SELECT id FROM sales WHERE business_id = ? AND idempotency_key = ? LIMIT 1',
            [bid, idempotencyKey]
          )
          if (previous[0]) return { saleId: previous[0].id, deduplicated: true }
        }
        const normalizedItems = items.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid sale item')
          const productId = safeId(Number(item.product_id)), qty = inputDecimal(item.quantity, 'Quantity')
          if (!productId) throw new Error('Product not found')
          if (decimalCompare(qty, 0) <= 0) throw new Error('Invalid quantity')
          return { productId, qty, itemDiscount: inputDecimal(item.discount_amount ?? 0, 'Item discount') }
        })
        const productIds = [...new Set(normalizedItems.map((item) => item.productId))].sort((a, b) => a - b)
        const products = new Map()
        for (const productId of productIds) {
          const rows = await connection.select(
            'SELECT * FROM products WHERE id = ? AND business_id = ? FOR UPDATE',
            [productId, bid]
          )
          if (!rows[0] || rows[0].is_active === false || rows[0].is_active === 0) throw new Error('Product not found or archived')
          products.set(productId, rows[0])
        }
        const lines = normalizedItems.map((item) => {
          const product = products.get(item.productId)
          const unitPrice = decimal(product.selling_price), taxRate = decimal(product.tax_rate)
          if (decimalCompare(unitPrice, 0) < 0 || decimalCompare(taxRate, 0) < 0) throw new Error(`Invalid pricing for ${product.name}`)
          const line = decimalMultiply(item.qty, unitPrice)
          if (decimalCompare(item.itemDiscount, 0) < 0 || decimalCompare(item.itemDiscount, line) > 0) throw new Error('Invalid sale item amount or discount')
          const tax = decimalDivide(decimalMultiply(line, taxRate), 100)
          return { p: product, qty: item.qty, line, tax, itemDiscount: item.itemDiscount, orderDiscount: 0 }
        })
        const subtotal = decimalSum(lines.map((line) => line.line))
        const taxTotal = decimalSum(lines.map((line) => line.tax))
        const requestedDiscount = inputDecimal(discountTotal ?? 0, 'Sale discount')
        if (decimalCompare(requestedDiscount, 0) < 0) throw new Error('Invalid sale discount')
        const itemDiscountTotal = decimalSum(lines.map((line) => line.itemDiscount))
        if (decimalCompare(itemDiscountTotal, subtotal) > 0) throw new Error('Item discounts exceed the sale subtotal')
        const discount = decimalAdd(itemDiscountTotal,
          decimalMin(requestedDiscount, decimalSubtract(subtotal, itemDiscountTotal)))
        const orderDiscountRemaining = decimalSubtract(discount, itemDiscountTotal)
        const remainingSubtotal = decimalSubtract(subtotal, itemDiscountTotal)
        let allocated = decimal(0)
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index], remainingLine = decimalSubtract(line.line, line.itemDiscount)
          line.orderDiscount = index === lines.length - 1
            ? decimalSubtract(orderDiscountRemaining, allocated)
            : decimalCompare(remainingSubtotal, 0) > 0
              ? decimalMultiplyDivide(orderDiscountRemaining, remainingLine, remainingSubtotal)
              : decimal(0)
          allocated = decimalAdd(allocated, line.orderDiscount)
        }
        const total = decimalSum(lines.map((line) =>
          decimalAdd(decimalSubtract(decimalSubtract(line.line, line.itemDiscount), line.orderDiscount), line.tax)))
        const paid = decimalSum(validatedPayments.map((payment) => payment.amount))
        if (decimalCompare(paid, total) > 0) throw new Error('Payment exceeds the sale total')
        const outstanding = decimalMax(0, decimalSubtract(total, paid))
        const paymentStatus = decimalCompare(outstanding, 0) === 0 ? 'paid' : decimalCompare(paid, 0) > 0 ? 'partial' : 'unpaid'
        const requestedStatus = body.payment_status ?? body.paymentStatus
        if (requestedStatus !== undefined && (!['paid', 'partial', 'unpaid'].includes(requestedStatus) || requestedStatus !== paymentStatus)) throw new Error('Payment status does not match the amount paid')
        if (outstanding > 0 && customerId === null) throw new Error('A customer is required for credit sales')
        let customer = null
        if (customerId !== null) {
          const rows = await connection.select('SELECT * FROM customers WHERE id = ? AND business_id = ? FOR UPDATE', [customerId, bid])
          customer = rows[0]
          if (!customer) throw new Error('Customer not found')
        }
        const allowNegative = (await connection.select('SELECT allow_negative_stock FROM businesses WHERE id = ?', [bid]))[0]
        const required = new Map()
        for (const line of lines) required.set(line.p.id, decimalAdd(required.get(line.p.id) ?? 0, line.qty))
        for (const [productId, qty] of required) {
          const product = products.get(productId)
          if (decimalCompare(product.stock_quantity, qty) < 0 && !bool(allowNegative?.allow_negative_stock)) {
            throw new Error(`Insufficient stock for ${product.name}`)
          }
        }
        if (decimalCompare(outstanding, 0) > 0) {
          const limit = decimal(customer.credit_limit ?? 0), balance = decimal(customer.outstanding_balance ?? 0)
          if (decimalCompare(limit, 0) < 0 || decimalCompare(balance, 0) < 0) throw new Error('Customer credit settings are invalid')
          const exposure = decimalAdd(balance, outstanding)
          if (decimalCompare(exposure, limit) > 0) throw new Error('Credit limit exceeded')
        }
        const counts = await connection.select('SELECT COUNT(*) AS c FROM sales WHERE business_id = ?', [bid])
        const receipt = `RCP-${now().toISOString().slice(0, 10).replace(/-/g, '')}-${String(Number(counts[0].c) + 1).padStart(5, '0')}`
        const saleInsert = await connection.execute(
          `INSERT INTO sales
            (business_id, branch_id, customer_id, receipt_number, subtotal, discount_amount, tax_amount, total,
             amount_paid, outstanding_balance, payment_status, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [bid, branchId, customerId, receipt, decimalText(subtotal), decimalText(discount), decimalText(taxTotal),
            decimalText(total), decimalText(paid), decimalText(outstanding), paymentStatus, idempotencyKey || null]
        )
        const saleId = insertId(saleInsert)
        for (const line of lines) {
          await connection.execute(
            `INSERT INTO sale_items
              (business_id, sale_id, product_id, product_name, quantity, unit_price, cost_price,
               discount_amount, tax_amount, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [bid, saleId, line.p.id, line.p.name, decimalText(line.qty), line.p.selling_price, line.p.cost_price,
              decimalText(decimalAdd(line.itemDiscount, line.orderDiscount)), decimalText(line.tax),
              decimalText(decimalSubtract(decimalSubtract(line.line, line.itemDiscount), line.orderDiscount))]
          )
          await recordMovement(connection, bid, branchId, line.p.id, 'sold', decimalText(line.qty), 'sale', saleId, null)
        }
        for (const payment of validatedPayments) {
          await connection.execute('INSERT INTO sale_payments (sale_id, method, amount, reference) VALUES (?, ?, ?, ?)',
            [saleId, payment.method, decimalText(payment.amount), payment.reference])
        }
        if (customer) {
          await connection.execute(
            `UPDATE customers SET outstanding_balance = outstanding_balance + ?, total_purchases = total_purchases + ?,
             last_purchase_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?`,
            [decimalText(outstanding), decimalText(total), customerId, bid]
          )
        }
        await audit(connection, bid, 'sale.create', 'sale', saleId, { receipt, total: decimalText(total) })
        return { saleId, deduplicated: false }
      })
      return res.status(result.deduplicated ? 200 : 201).json(result)
    } catch (error) {
      return res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))

  router.get('/api/inventory/transfers', asyncRoute(async (req, res) => {
    const rows = await database.select(
      `SELECT transfer.*, product.name AS product_name, product.sku,
        from_branch.name AS from_branch_name, to_branch.name AS to_branch_name
       FROM inventory_transfers AS transfer
       JOIN products AS product ON product.id = transfer.product_id AND product.business_id = transfer.business_id
       JOIN branches AS from_branch ON from_branch.id = transfer.from_branch_id AND from_branch.business_id = transfer.business_id
       JOIN branches AS to_branch ON to_branch.id = transfer.to_branch_id AND to_branch.business_id = transfer.business_id
       WHERE transfer.business_id = ? ORDER BY transfer.created_at DESC LIMIT 100`,
      [businessId(req)]
    )
    res.json(rows)
  }))
  router.post('/api/inventory/transfer', asyncRoute(async (req, res) => {
    const bid = businessId(req), b = req.body ?? {}
    const quantity = Number(b.quantity), productId = safeId(Number(b.productId))
    const fromBranchId = safeId(Number(b.fromBranchId)), toBranchId = safeId(Number(b.toBranchId))
    if (!(quantity > 0) || !Number.isSafeInteger(quantity)) return res.status(400).json({ error: 'Quantity must be a positive whole number' })
    if (!productId || !fromBranchId || !toBranchId) return res.status(400).json({ error: 'Product and both branches are required' })
    if (fromBranchId === toBranchId) return res.status(400).json({ error: 'Source and destination branches must differ' })
    try {
      const transferId = await tx(async (connection) => {
        const productRows = await connection.select('SELECT * FROM products WHERE id = ? AND business_id = ? FOR UPDATE', [productId, bid])
        const product = productRows[0]
        if (!product) throw new Error('Product not found')
        const branches = await connection.select(
          'SELECT * FROM branches WHERE business_id = ? AND id IN (?, ?) ORDER BY id FOR UPDATE',
          [bid, fromBranchId, toBranchId]
        )
        const from = branches.find((branch) => Number(branch.id) === fromBranchId)
        const to = branches.find((branch) => Number(branch.id) === toBranchId)
        if (!from || !to) throw new Error('Branch not found')
        const stockRows = await connection.select(
          'SELECT quantity FROM branch_stock WHERE business_id = ? AND branch_id = ? AND product_id = ? FOR UPDATE',
          [bid, fromBranchId, productId]
        )
        const available = decimal(stockRows[0]?.quantity ?? 0)
        if (decimalCompare(available, quantity) < 0) throw new Error(`Insufficient stock at ${from.name}: only ${decimalText(available)} available`)
        const inserted = await connection.execute(
          `INSERT INTO inventory_transfers (business_id, product_id, from_branch_id, to_branch_id, quantity, notes)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [bid, productId, fromBranchId, toBranchId, decimalText(quantity), b.notes || null]
        )
        const id = insertId(inserted)
        await recordMovement(connection, bid, fromBranchId, productId, 'transfer_out', decimalText(quantity), 'transfer', id, b.notes || `Transfer to ${to.name}`)
        await recordMovement(connection, bid, toBranchId, productId, 'transfer_in', decimalText(quantity), 'transfer', id, b.notes || `Transfer from ${from.name}`)
        await audit(connection, bid, 'inventory.transfer', 'inventory_transfers', id, { product: product.name, from: from.name, to: to.name, qty: decimalText(quantity) })
        return id
      })
      res.status(201).json({ transferId })
    } catch (error) {
      res.status(400).json({ error: publicErrorMessage(error) })
    }
  }))

  router.get('/api/dashboard', asyncRoute(async (req, res) => {
    const bid = businessId(req), range = req.query.range || '7d', nowDate = now()
    const start = new Date(nowDate)
    if (range === 'today') start.setHours(0, 0, 0, 0)
    else if (range === '7d') start.setDate(nowDate.getDate() - 7)
    else start.setDate(nowDate.getDate() - 30)
    const branchId = req.query.branchId ? safeId(String(req.query.branchId)) : null
    await assertBranch(database, branchId, bid)
    const sales = await database.select(
      `SELECT * FROM sales WHERE business_id = ? AND sale_date >= ? AND status != 'voided'
       ${branchId ? 'AND branch_id = ?' : ''} ORDER BY sale_date DESC`,
      branchId ? [bid, timestamp(start), branchId] : [bid, timestamp(start)]
    )
    const saleIds = sales.map((sale) => sale.id)
    const items = saleIds.length
      ? await database.select(
        `SELECT * FROM sale_items WHERE business_id = ? AND sale_id IN (${saleIds.map(() => '?').join(',')})`,
        [bid, ...saleIds]
      )
      : []
    let grossProfit = decimal(0)
    const best = new Map()
    for (const item of items) {
      const quantity = decimal(item.quantity)
      grossProfit = decimalAdd(grossProfit,
        decimalMultiply(quantity, decimalSubtract(item.unit_price, item.cost_price)))
      const current = best.get(item.product_name) ?? { name: item.product_name, qty: decimal(0), revenue: decimal(0) }
      current.qty = decimalAdd(current.qty, quantity)
      current.revenue = decimalAdd(current.revenue, item.line_total)
      best.set(item.product_name, current)
    }
    const products = await database.select('SELECT * FROM products WHERE business_id = ?', [bid])
    const inventoryValue = decimalSum(products.map((product) =>
      decimalMultiply(product.stock_quantity, product.cost_price)))
    const outstanding = await database.select('SELECT COALESCE(SUM(outstanding_balance), 0) AS t FROM customers WHERE business_id = ?', [bid])
    const expenses = await database.select(
      `SELECT COALESCE(SUM(amount), 0) AS t FROM expenses
       WHERE business_id = ? AND expense_date >= ? ${branchId ? 'AND branch_id = ?' : ''}`,
      branchId ? [bid, start.toISOString().slice(0, 10), branchId] : [bid, start.toISOString().slice(0, 10)]
    )
    const today = nowDate.toISOString().slice(0, 10)
    const revenueToday = decimalSum(sales.filter((sale) => String(sale.sale_date).slice(0, 10) === today).map((sale) => sale.total))
    const totalRevenue = decimalSum(sales.map((sale) => sale.total))
    const days = range === 'today' ? 1 : range === '7d' ? 7 : 30
    const dailySeries = []
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const date = new Date(nowDate)
      date.setDate(nowDate.getDate() - offset)
      const key = date.toISOString().slice(0, 10)
      dailySeries.push({
        date: key,
        revenue: decimalNumber(decimalSum(sales.filter((sale) =>
          String(sale.sale_date).slice(0, 10) === key).map((sale) => sale.total))),
        profit: 0,
      })
    }
    res.json({
      todaySales: decimalNumber(revenueToday),
      totalRevenue: decimalNumber(totalRevenue),
      grossProfit: decimalNumber(grossProfit),
      totalProducts: products.filter((product) => bool(product.is_active)).length,
      lowStockCount: products.filter((product) => bool(product.is_active)
        && decimalCompare(product.stock_quantity, product.min_stock_level) <= 0).length,
      inventoryValue: decimalNumber(inventoryValue),
      outstandingCredit: decimalNumber(outstanding[0]?.t ?? 0),
      totalExpenses: decimalNumber(expenses[0]?.t ?? 0),
      recentSales: sales.slice(0, 8).map((sale) => ({
        id: sale.id, receipt_number: sale.receipt_number, total: decimalNumber(sale.total),
        sale_date: sale.sale_date, payment_status: sale.payment_status,
      })),
      bestSellers: [...best.values()]
        .sort((a, b) => decimalCompare(b.qty, a.qty))
        .slice(0, 5)
        .map((item) => ({ ...item, qty: decimalNumber(item.qty), revenue: decimalNumber(item.revenue) })),
      dailySeries,
    })
  }))
  router.get('/api/reports', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const from = req.query.from || new Date(now().getTime() - 29 * 86400000).toISOString().slice(0, 10)
    const to = req.query.to || now().toISOString().slice(0, 10)
    const branchId = req.query.branchId ? safeId(String(req.query.branchId)) : null
    await assertBranch(database, branchId, bid)
    const sales = await database.select(
      `SELECT * FROM sales WHERE business_id = ? AND sale_date >= ? AND sale_date <= ? AND status != 'voided'
       ${branchId ? 'AND branch_id = ?' : ''}`,
      branchId ? [bid, `${from} 00:00:00`, `${to} 23:59:59`, branchId] : [bid, `${from} 00:00:00`, `${to} 23:59:59`]
    )
    const saleIds = sales.map((sale) => sale.id)
    const items = saleIds.length
      ? await database.select(
        `SELECT * FROM sale_items WHERE business_id = ? AND sale_id IN (${saleIds.map(() => '?').join(',')})`,
        [bid, ...saleIds]
      )
      : []
    const revenue = decimalSum(sales.map((sale) => sale.total))
    let cogs = decimal(0)
    const performance = new Map(), sold = new Map()
    for (const item of items) {
      const qty = decimal(item.quantity), cost = decimal(item.cost_price)
      cogs = decimalAdd(cogs, decimalMultiply(qty, cost))
      const current = performance.get(item.product_name) ?? {
        name: item.product_name, qty: decimal(0), revenue: decimal(0), profit: decimal(0),
      }
      current.qty = decimalAdd(current.qty, qty)
      current.revenue = decimalAdd(current.revenue, item.line_total)
      current.profit = decimalAdd(current.profit,
        decimalMultiply(qty, decimalSubtract(item.unit_price, item.cost_price)))
      performance.set(item.product_name, current)
      sold.set(item.product_id, decimalAdd(sold.get(item.product_id) ?? 0, qty))
    }
    const expenses = await database.select(
      `SELECT COALESCE(SUM(amount), 0) AS t FROM expenses
       WHERE business_id = ? AND expense_date >= ? AND expense_date <= ? ${branchId ? 'AND branch_id = ?' : ''}`,
      branchId ? [bid, from, to, branchId] : [bid, from, to]
    )
    const products = await database.select('SELECT * FROM products WHERE business_id = ? AND is_active = 1', [bid])
    const inventoryValue = decimalSum(products.map((product) =>
      decimalMultiply(product.stock_quantity, product.cost_price)))
    const [credit, purchases] = await Promise.all([
      database.select('SELECT COALESCE(SUM(outstanding_balance), 0) AS t FROM customers WHERE business_id = ?', [bid]),
      database.select(
        `SELECT COALESCE(SUM(total_amount), 0) AS t FROM purchases
         WHERE business_id = ? AND status != 'cancelled' AND created_at >= ? AND created_at <= ?`,
        [bid, `${from} 00:00:00`, `${to} 23:59:59`]
      ),
    ])
    const daily = []
    const start = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`)
    for (const date = new Date(start); date <= end; date.setUTCDate(date.getUTCDate() + 1)) {
      const key = date.toISOString().slice(0, 10)
      daily.push({
        date: key,
        revenue: decimalNumber(decimalSum(sales.filter((sale) =>
          String(sale.sale_date).slice(0, 10) === key).map((sale) => sale.total))),
        profit: 0,
      })
    }
    res.json({
      pnl: {
        revenue: decimalNumber(revenue),
        cogs: decimalNumber(cogs),
        grossProfit: decimalNumber(decimalSubtract(revenue, cogs)),
        expenses: decimalNumber(expenses[0]?.t ?? 0),
        netProfit: decimalNumber(decimalSubtract(decimalSubtract(revenue, cogs), expenses[0]?.t ?? 0)),
      },
      daily,
      productPerf: [...performance.values()]
        .sort((a, b) => decimalCompare(b.revenue, a.revenue))
        .slice(0, 10)
        .map((item) => ({
          ...item,
          qty: decimalNumber(item.qty),
          revenue: decimalNumber(item.revenue),
          profit: decimalNumber(item.profit),
        })),
      slowMovers: products.map((product) => ({
        name: product.name,
        stock: product.stock_quantity,
        sold: sold.get(product.id) ?? 0,
      })).sort((a, b) => decimalCompare(a.sold, b.sold)).slice(0, 8).map((product) => ({
        name: product.name,
        stock: decimalNumber(product.stock),
        sold: decimalNumber(product.sold),
      })),
      inventoryVal: decimalNumber(inventoryValue),
      creditTotal: decimalNumber(credit[0]?.t ?? 0),
      supplierSpend: decimalNumber(purchases[0]?.t ?? 0),
    })
  }))

  router.post('/api/support/tickets', asyncRoute(async (req, res) => {
    const bid = businessId(req), input = supportInput(req)
    if (input.error) return res.status(400).json({ error: input.error })
    const creatorId = safeId(req.session.user_id)
    if (!creatorId) return res.status(403).json({ error: 'Your authenticated business context is unavailable.' })
    const ticket = await tx(async (connection) => {
      await connection.select('SELECT id FROM businesses WHERE id = ? FOR UPDATE', [bid])
      const previous = await connection.select(
        `SELECT id, ticket_ref, notification_status, status FROM support_tickets
         WHERE business_id = ? AND created_by_user_id = ? AND idempotency_key = ? LIMIT 1`,
        [bid, creatorId, input.idempotencyKey]
      )
      if (previous[0]) return { ...previous[0], duplicate: true }
      const ticketRef = `HH-${crypto.randomUUID().toUpperCase()}`
      const inserted = await connection.execute(
        `INSERT INTO support_tickets
          (ticket_ref, business_id, created_by_user_id, contact_name, contact_email, subject,
           message, category, priority, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NORMAL', ?)`,
        [ticketRef, bid, creatorId, input.name, input.email, input.subject, input.message, input.category, input.idempotencyKey]
      )
      const id = insertId(inserted)
      await connection.execute(
        `INSERT INTO support_ticket_events
          (ticket_id, business_id, actor_user_id, actor_role, event_type, new_status, notification_status)
         VALUES (?, ?, ?, ?, 'created', 'OPEN', 'pending')`,
        [id, bid, creatorId, req.role]
      )
      const businesses = await connection.select('SELECT name FROM businesses WHERE id = ?', [bid])
      return { id, ticket_ref: ticketRef, status: 'OPEN', duplicate: false, business_name: businesses[0]?.name ?? 'Unknown' }
    })
    if (ticket.duplicate) {
      return res.status(200).json({
        ticketRef: ticket.ticket_ref,
        status: ticket.status,
        notificationStatus: ticket.notification_status,
        duplicate: true,
      })
    }
    const notificationStatus = await deliverSupportEmail({
      to: supportEmail,
      replyTo: input.email,
      subject: `[HESABU HELA Support ${ticket.ticket_ref}] ${input.subject}`,
      text: [
        `Ticket: ${ticket.ticket_ref}`,
        `Business: ${ticket.business_name}`,
        `Name: ${input.name}`,
        `Reply-to: ${input.email}`,
        `Category: ${input.category}`,
        '',
        input.message,
      ].join('\n'),
    })
    await tx(async (connection) => {
      await connection.execute(
        'UPDATE support_tickets SET notification_status = ? WHERE id = ? AND business_id = ?',
        [notificationStatus, ticket.id, bid]
      )
      await connection.execute(
        `UPDATE support_ticket_events SET notification_status = ?
         WHERE ticket_id = ? AND business_id = ? AND event_type = 'created'`,
        [notificationStatus, ticket.id, bid]
      )
    })
    res.status(201).json({ ticketRef: ticket.ticket_ref, status: ticket.status, notificationStatus })
  }))
  router.get('/api/support/tickets', asyncRoute(async (req, res) => {
    res.json(await database.select(
      `SELECT ticket_ref AS ticketRef, subject, category, priority, status,
        created_at AS createdAt, updated_at AS updatedAt, resolved_at AS resolvedAt
       FROM support_tickets WHERE business_id = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
      [businessId(req)]
    ))
  }))
  router.get('/api/support/tickets/:ticketRef', asyncRoute(async (req, res) => {
    const bid = businessId(req)
    const tickets = await database.select(
      `SELECT id, ticket_ref AS ticketRef, contact_name AS contactName,
        contact_email AS contactEmail, subject, message, category, priority, status,
        created_at AS createdAt, updated_at AS updatedAt, resolved_at AS resolvedAt
       FROM support_tickets WHERE business_id = ? AND ticket_ref = ?`,
      [bid, req.params.ticketRef]
    )
    const ticket = tickets[0]
    if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' })
    const events = await database.select(
      `SELECT event.actor_role AS actorRole, event.event_type AS eventType,
        event.previous_status AS previousStatus, event.new_status AS newStatus,
        event.message, event.notification_status AS notificationStatus,
        event.created_at AS createdAt, user.full_name AS actorName
       FROM support_ticket_events AS event
       JOIN users AS user ON user.id = event.actor_user_id
       WHERE event.business_id = ? AND event.ticket_id = ?
       ORDER BY event.created_at, event.id`,
      [bid, ticket.id]
    )
    const { id: _ticketId, ...ticketDetails } = ticket
    res.json({ ticket: ticketDetails, events })
  }))
  router.put('/api/support/tickets/:ticketRef/status', asyncRoute(async (req, res) => {
    const status = String(req.body?.status ?? '').trim().toUpperCase()
    if (!SUPPORT_STATUSES.has(status)) return res.status(400).json({ error: 'Choose a valid support ticket status.' })
    const bid = businessId(req)
    const result = await tx(async (connection) => {
      const rows = await connection.select(
        'SELECT id, ticket_ref, status FROM support_tickets WHERE business_id = ? AND ticket_ref = ? FOR UPDATE',
        [bid, req.params.ticketRef]
      )
      const ticket = rows[0]
      if (!ticket) return null
      if (ticket.status === status) return { ...ticket, changed: false }
      await connection.execute(
        `UPDATE support_tickets SET status = ?, updated_at = UTC_TIMESTAMP(3),
          resolved_at = CASE WHEN ? IN ('RESOLVED', 'CLOSED')
            THEN COALESCE(resolved_at, UTC_TIMESTAMP(3)) ELSE NULL END
         WHERE id = ? AND business_id = ?`,
        [status, status, ticket.id, bid]
      )
      await connection.execute(
        `INSERT INTO support_ticket_events
          (ticket_id, business_id, actor_user_id, actor_role, event_type, previous_status, new_status)
         VALUES (?, ?, ?, ?, 'status_changed', ?, ?)`,
        [ticket.id, bid, req.session.user_id, req.role, ticket.status, status]
      )
      return { ...ticket, status, changed: true }
    })
    if (!result) return res.status(404).json({ error: 'Support ticket not found.' })
    res.json({ ticketRef: result.ticket_ref, status: result.status, changed: result.changed })
  }))
  router.post('/api/support/tickets/:ticketRef/responses', asyncRoute(async (req, res) => {
    const message = String(req.body?.message ?? '').trim()
    const idempotencyKey = String(req.get('Idempotency-Key') ?? req.body?.idempotencyKey ?? '').trim()
    if (message.length < 10 || message.length > 5000) return res.status(400).json({ error: 'The response must be between 10 and 5000 characters.' })
    if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) return res.status(400).json({ error: 'A valid response submission key is required.' })
    const bid = businessId(req)
    const response = await tx(async (connection) => {
      const rows = await connection.select(
        'SELECT id, ticket_ref, contact_email FROM support_tickets WHERE business_id = ? AND ticket_ref = ? FOR UPDATE',
        [bid, req.params.ticketRef]
      )
      const ticket = rows[0]
      if (!ticket) return null
      const previous = await connection.select(
        `SELECT id, notification_status FROM support_ticket_events
         WHERE ticket_id = ? AND actor_user_id = ? AND idempotency_key = ? LIMIT 1`,
        [ticket.id, req.session.user_id, idempotencyKey]
      )
      if (previous[0]) return { ...ticket, eventId: previous[0].id, notificationStatus: previous[0].notification_status, duplicate: true }
      const inserted = await connection.execute(
        `INSERT INTO support_ticket_events
          (ticket_id, business_id, actor_user_id, actor_role, event_type, message, idempotency_key, notification_status)
         VALUES (?, ?, ?, ?, 'response_added', ?, ?, 'pending')`,
        [ticket.id, bid, req.session.user_id, req.role, message, idempotencyKey]
      )
      await connection.execute('UPDATE support_tickets SET updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND business_id = ?', [ticket.id, bid])
      return { ...ticket, eventId: insertId(inserted), duplicate: false }
    })
    if (!response) return res.status(404).json({ error: 'Support ticket not found.' })
    if (response.duplicate) {
      return res.status(200).json({
        ticketRef: response.ticket_ref,
        notificationStatus: response.notificationStatus,
        duplicate: true,
      })
    }
    const notificationStatus = await deliverSupportEmail({
      to: response.contact_email,
      replyTo: supportEmail,
      subject: `[HESABU HELA Support ${response.ticket_ref}] A response to your ticket`,
      text: `A business administrator has responded to ticket ${response.ticket_ref}:\n\n${message}`,
    })
    await database.execute(
      'UPDATE support_ticket_events SET notification_status = ? WHERE id = ? AND business_id = ?',
      [notificationStatus, response.eventId, bid]
    )
    res.status(201).json({ ticketRef: response.ticket_ref, notificationStatus })
  }))

  router.get('/api/subscription/payments/:paymentId', asyncRoute(async (req, res) => {
    const paymentId = safeId(req.params.paymentId)
    if (!paymentId) return res.status(404).json({ error: 'Payment not found.' })
    const payments = await database.select(
      `SELECT id, amount_kes, method, status, mpesa_checkout_request_id,
        mpesa_merchant_request_id, mpesa_receipt_number, created_at
       FROM payment_transactions WHERE id = ? AND business_id = ?`,
      [paymentId, businessId(req)]
    )
    const payment = payments[0]
    if (!payment) return res.status(404).json({ error: 'Payment not found.' })
    res.json({
      id: payment.id,
      amount_kes: payment.amount_kes,
      method: payment.method,
      status: payment.status,
      mpesa_receipt_number: payment.mpesa_receipt_number,
      created_at: payment.created_at,
      simulated: payment.mpesa_checkout_request_id ? payment.mpesa_merchant_request_id === null : null,
    })
  }))
  router.post('/api/subscription/pay', (_req, res) => res.status(410).json({ error: 'Automatic M-Pesa payments are unavailable.' }))
  router.post('/api/subscription/mpesa/callback', (_req, res) => res.status(410).json({ error: 'M-Pesa callbacks are unavailable.' }))



  return router
}
