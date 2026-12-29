// Demo seed data — creates one business with realistic Kenyan retail data so
// every module is demonstrable out of the box. Delete data/helatrak.db to reset.
// This is development seed data only; production deployments start empty.

import { db, getBusiness } from './db.js'
import { TRIAL_DURATION_MS } from './subscription-policy.js'
import crypto from 'node:crypto'

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function seedIfEmpty() {
  // Demo seeding is development-only. Production never seeds demo data
  // unless SEED_DEMO=1 is explicitly set by an operator.
  const isProd = process.env.NODE_ENV === 'production'
  if (process.env.SEED_DEMO === '0') return
  if (isProd && process.env.SEED_DEMO !== '1') return

  const existingBusiness = getBusiness()
  if (existingBusiness) {
    const demoEmail = 'admin@helatrak.test'
    const demoUser = db.prepare('SELECT id FROM users WHERE email = ?').get(demoEmail)
    if (!demoUser) {
      db.prepare('INSERT INTO users (email, password_hash, full_name) VALUES (?, ?, ?)')
        .run(demoEmail, hashPassword('admin'), 'HELATRAK Demo Admin')
      const member = db.prepare("SELECT id FROM business_members WHERE business_id = ? AND email = ?").get(existingBusiness.id, demoEmail)
      if (!member) {
        db.prepare('INSERT INTO business_members (business_id, email, full_name, phone, role, status) VALUES (?, ?, ?, ?, ?, ?)')
          .run(existingBusiness.id, demoEmail, 'HELATRAK Demo Admin', '0700 000 000', 'admin', 'active')
      }
    } else {
      const member = db.prepare("SELECT id FROM business_members WHERE business_id = ? AND email = ?").get(existingBusiness.id, demoEmail)
      if (!member) {
        db.prepare('INSERT INTO business_members (business_id, email, full_name, phone, role, status) VALUES (?, ?, ?, ?, ?, ?)')
          .run(existingBusiness.id, demoEmail, 'HELATRAK Demo Admin', '0700 000 000', 'admin', 'active')
      }
    }
    return false
  }

  const seed = db.transaction(() => {
    const biz = db.prepare(
      `INSERT INTO businesses (name, business_type, phone, email, location, currency, tax_pin, receipt_footer)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('Nakuru Mart Ltd', 'supermarket', '0712 345 678', 'info@nakurumart.co.ke', 'Kenyatta Avenue, Nakuru', 'KES', 'A012345678X', 'Thank you for shopping with us! Karibu tena.')

    const bid = Number(biz.lastInsertRowid)

    db.prepare('INSERT INTO business_members (business_id, email, full_name, phone, role, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run(bid, 'owner@nakurumart.co.ke', 'Jane Wanjiku', '0712 345 678', 'owner', 'active')
    db.prepare('INSERT INTO users (email, password_hash, full_name) VALUES (?, ?, ?)')
      .run('admin@helatrak.test', hashPassword('admin'), 'HELATRAK Demo Admin')
    db.prepare('INSERT INTO business_members (business_id, email, full_name, phone, role, status) VALUES (?, ?, ?, ?, ?, ?)')
      .run(bid, 'admin@helatrak.test', 'HELATRAK Demo Admin', '0700 000 000', 'admin', 'active')

    db.prepare('INSERT INTO branches (business_id, name, location, phone, is_default) VALUES (?, ?, ?, ?, ?)')
      .run(bid, 'Main Branch — CBD', 'Kenyatta Avenue, Nakuru', '0712 345 678', 1)
    db.prepare('INSERT INTO branches (business_id, name, location, phone, is_default) VALUES (?, ?, ?, ?, ?)')
      .run(bid, 'Pipeline Branch', 'Pipeline, Nakuru', '0722 111 222', 0)

    const plan = db.prepare(
      `SELECT id FROM plans
       WHERE is_active = 1
       ORDER BY CASE WHEN name = 'Mwananchi Business' THEN 0 ELSE 1 END, sort_order, id
       LIMIT 1`
    ).get()
    const trialEnds = new Date(Date.now() + TRIAL_DURATION_MS).toISOString()
    db.prepare('INSERT INTO subscriptions (business_id, plan_id, status, trial_ends_at, current_period_start, current_period_end) VALUES (?, ?, ?, ?, ?, ?)')
      .run(bid, plan.id, 'trial', trialEnds, new Date().toISOString(), trialEnds)

    const catIns = db.prepare('INSERT INTO product_categories (business_id, name, description) VALUES (?, ?, ?)')
    const cats = {}
    for (const [name, desc] of [['Groceries', 'Food and household essentials'], ['Beverages', 'Drinks and juices'], ['Electronics', 'Phones and accessories'], ['Clothing', 'Apparel and footwear']]) {
      cats[name] = Number(catIns.run(bid, name, desc).lastInsertRowid)
    }

    const supIns = db.prepare('INSERT INTO suppliers (business_id, business_name, contact_person, phone, email, location, payment_terms) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const s1 = Number(supIns.run(bid, 'Unga Millers Ltd', 'Peter Otieno', '0733 456 789', 'sales@ungamillers.co.ke', 'Industrial Area, Nakuru', 'Net 14 days').lastInsertRowid)
    const s2 = Number(supIns.run(bid, 'Safari Beverages', 'Mary Achieng', '0744 567 890', 'orders@safaribev.co.ke', 'Nakuru', 'Cash on delivery').lastInsertRowid)

    const prodIns = db.prepare(
      `INSERT INTO products (business_id, category_id, supplier_id, name, sku, barcode, cost_price, selling_price, stock_quantity, min_stock_level, unit, tax_rate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const products = [
      ['Unga ya Ugali 2kg', 'SKU-UG-001', '6001002000011', 95, 130, 120, 20, 'pcs', 0, cats.Groceries, s1],
      ['Maize Meal 1kg', 'SKU-UG-002', '6001002000028', 55, 75, 8, 20, 'pcs', 0, cats.Groceries, s1],
      ['Cooking Oil 2L', 'SKU-UG-003', '6001002000035', 380, 460, 45, 10, 'pcs', 16, cats.Groceries, s1],
      ['Sukuma Wiki Bunch', 'SKU-UG-004', null, 15, 25, 60, 15, 'pcs', 0, cats.Groceries, s1],
      ['Soda 500ml', 'SKU-BV-001', '6001002000059', 45, 60, 200, 50, 'pcs', 16, cats.Beverages, s2],
      ['Fresh Juice 1L', 'SKU-BV-002', '6001002000066', 110, 150, 30, 10, 'pcs', 16, cats.Beverages, s2],
      ['Mineral Water 1.5L', 'SKU-BV-003', '6001002000073', 35, 50, 90, 24, 'pcs', 0, cats.Beverages, s2],
      ['USB-C Cable 1m', 'SKU-EL-001', '6001002000080', 250, 450, 25, 5, 'pcs', 16, cats.Electronics, null],
      ['Phone Charger 20W', 'SKU-EL-002', '6001002000097', 600, 950, 12, 5, 'pcs', 16, cats.Electronics, null],
      ['Wireless Earbuds', 'SKU-EL-003', '6001002000103', 1200, 1999, 4, 3, 'pcs', 16, cats.Electronics, null],
      ['Men\'s T-Shirt', 'SKU-CL-001', '6001002000110', 500, 850, 18, 5, 'pcs', 16, cats.Clothing, null],
      ['Ladies Handbag', 'SKU-CL-002', '6001002000127', 900, 1500, 6, 3, 'pcs', 16, cats.Clothing, null],
    ]
    const prodIds = {}
    for (const [name, sku, barcode, cost, price, stock, min, unit, tax, cat, sup] of products) {
      prodIds[sku] = Number(prodIns.run(bid, cat, sup, name, sku, barcode, cost, price, stock, min, unit, tax).lastInsertRowid)
    }

    // Opening stock movements (ledger).
    const movIns = db.prepare(
      `INSERT INTO inventory_movements (business_id, branch_id, product_id, movement_type, quantity, previous_quantity, new_quantity, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    for (const [name, sku, , , , stock] of products) {
      movIns.run(bid, 1, prodIds[sku], 'initial', stock, 0, stock, 'Opening stock count')
    }

    const custIns = db.prepare('INSERT INTO customers (business_id, name, phone, email, location, credit_limit, outstanding_balance, total_purchases) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    const c1 = Number(custIns.run(bid, 'Hotel Tumaini', '0722 333 444', 'procurement@tumaini.co.ke', 'Nakuru CBD', 50000, 18500, 124000).lastInsertRowid)
    custIns.run(bid, 'Brian Kiprop', '0733 444 555', null, 'Milimani, Nakuru', 10000, 0, 8600)
    custIns.run(bid, 'Grace Nyambura', '0744 555 666', 'grace@example.com', 'Freehold, Nakuru', 20000, 3200, 41200)

    const expCatIns = db.prepare('INSERT INTO expense_categories (business_id, name) VALUES (?, ?)')
    const expCats = {}
    for (const n of ['Rent', 'Electricity', 'Water', 'Transport', 'Salaries', 'Internet']) {
      expCats[n] = Number(expCatIns.run(bid, n).lastInsertRowid)
    }
    const expIns = db.prepare('INSERT INTO expenses (business_id, branch_id, category_id, description, amount, payment_method, expense_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const today = new Date().toISOString().slice(0, 10)
    expIns.run(bid, 1, expCats.Rent, 'Monthly shop rent — CBD premises', 45000, 'bank', today)
    expIns.run(bid, 1, expCats.Electricity, 'KPLC token purchase', 6800, 'mpesa', today)
    expIns.run(bid, 1, expCats.Transport, 'Delivery van fuel', 5200, 'cash', today)
    expIns.run(bid, 1, expCats.Internet, 'Safaricom home fibre', 3500, 'mpesa', today)

    // A few days of sales history so dashboards and reports have real numbers.
    const saleIns = db.prepare(
      `INSERT INTO sales (business_id, branch_id, customer_id, receipt_number, subtotal, discount_amount, tax_amount, total, amount_paid, outstanding_balance, payment_status, sale_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const itemIns = db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, cost_price, discount_amount, tax_amount, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const payIns = db.prepare('INSERT INTO sale_payments (sale_id, method, amount, reference) VALUES (?, ?, ?, ?)')
    const stockUpd = db.prepare('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ?')
    const movSale = db.prepare(
      `INSERT INTO inventory_movements (business_id, branch_id, product_id, movement_type, quantity, previous_quantity, new_quantity, reference_type, reference_id)
       VALUES (?, ?, ?, 'sold', ?, ?, ?, 'sale', ?)`
    )

    const dayMs = 86400000
    const baskets = [
      { daysAgo: 6, items: [['SKU-UG-001', 5], ['SKU-UG-003', 2], ['SKU-BV-001', 12]], customer: null, method: 'cash' },
      { daysAgo: 5, items: [['SKU-UG-001', 10], ['SKU-UG-002', 6], ['SKU-BV-002', 4]], customer: c1, method: 'credit' },
      { daysAgo: 4, items: [['SKU-EL-001', 2], ['SKU-EL-002', 1]], customer: null, method: 'mpesa' },
      { daysAgo: 3, items: [['SKU-UG-001', 8], ['SKU-UG-004', 10], ['SKU-BV-001', 20], ['SKU-BV-003', 6]], customer: null, method: 'cash' },
      { daysAgo: 2, items: [['SKU-CL-001', 3], ['SKU-CL-002', 1]], customer: null, method: 'mpesa' },
      { daysAgo: 1, items: [['SKU-UG-001', 7], ['SKU-UG-003', 3], ['SKU-BV-001', 15], ['SKU-EL-003', 1]], customer: null, method: 'cash' },
      { daysAgo: 0, items: [['SKU-UG-001', 4], ['SKU-BV-002', 5], ['SKU-UG-004', 8]], customer: null, method: 'cash' },
    ]

    baskets.forEach((b, i) => {
      const date = new Date(Date.now() - b.daysAgo * dayMs).toISOString()
      let subtotal = 0, tax = 0
      const lines = b.items.map(([sku, qty]) => {
        const p = db.prepare('SELECT * FROM products WHERE id = ?').get(prodIds[sku])
        const line = qty * p.selling_price
        subtotal += line
        tax += line * (p.tax_rate / 100)
        return { p, qty, line, tax: line * (p.tax_rate / 100) }
      })
      const total = subtotal + tax
      const paid = b.method === 'credit' ? 0 : total
      const status = b.method === 'credit' ? 'unpaid' : 'paid'
      const receipt = `RCP-${date.slice(0, 10).replace(/-/g, '')}-${String(i + 1).padStart(5, '0')}`
      const sale = saleIns.run(bid, 1, b.customer, receipt, subtotal, 0, tax, total, paid, total - paid, status, date)
      const saleId = Number(sale.lastInsertRowid)
      for (const l of lines) {
        itemIns.run(saleId, l.p.id, l.p.name, l.qty, l.p.selling_price, l.p.cost_price, 0, l.tax, l.line)
        const before = db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(l.p.id).stock_quantity
        stockUpd.run(l.qty, l.p.id)
        movSale.run(bid, 1, l.p.id, l.qty, before, before - l.qty, saleId)
      }
      if (b.method !== 'credit') payIns.run(saleId, b.method, paid, b.method === 'mpesa' ? 'QK7X2P9M4N' : null)
    })

    db.prepare('INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)')
      .run(bid, 'low_stock', 'Low stock alert', 'Maize Meal 1kg is below its minimum stock level.')
    db.prepare('INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)')
      .run(bid, 'subscription', 'Trial ending soon', 'Your free trial ends in 1 day. Renew with M-Pesa to keep full access.')
  })

  seed()
  return true
}
