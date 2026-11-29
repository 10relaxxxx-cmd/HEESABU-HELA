// HESABU HELA backend database layer (SQLite via better-sqlite3).
// Mirrors the PostgreSQL schema in supabase/migrations/0001_initial_schema.sql,
// adapted for a single-tenant fullstack deployment. All financial and inventory
// writes happen inside transactions on the server — never trusted from the client.

import Database from 'better-sqlite3'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = path.join(__dirname, '..', 'data')
fs.mkdirSync(dataDir, { recursive: true })

export const db = new Database(process.env.DB_PATH || path.join(dataDir, 'hesabuhela.db'))
db.pragma('journal_mode = WAL')
db.pragma('foreign_keys = ON')

db.exec(`
CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  business_type TEXT NOT NULL DEFAULT 'general_retail',
  phone TEXT, email TEXT, location TEXT,
  currency TEXT NOT NULL DEFAULT 'KES',
  timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
  logo_url TEXT, tax_pin TEXT,
  receipt_footer TEXT DEFAULT 'Thank you for shopping with us!',
  allow_negative_stock INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS business_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'cashier',
  status TEXT NOT NULL DEFAULT 'invited',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(business_id, email)
);

CREATE TABLE IF NOT EXISTS branches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  location TEXT, phone TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  monthly_price_kes INTEGER NOT NULL DEFAULT 0,
  max_users INTEGER NOT NULL DEFAULT 1,
  max_branches INTEGER NOT NULL DEFAULT 1,
  storage_mb INTEGER NOT NULL DEFAULT 100,
  support_level TEXT NOT NULL DEFAULT 'email',
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  features TEXT
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL UNIQUE REFERENCES businesses(id) ON DELETE CASCADE,
  plan_id INTEGER NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'trial',
  trial_ends_at TEXT,
  current_period_start TEXT,
  current_period_end TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payment_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  amount_kes INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT 'mpesa',
  status TEXT NOT NULL DEFAULT 'pending',
  mpesa_checkout_request_id TEXT,
  mpesa_merchant_request_id TEXT,
  mpesa_receipt_number TEXT,
  phone_number TEXT,
  idempotency_key TEXT UNIQUE,
  raw_callback TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS product_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  UNIQUE(business_id, name)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  business_name TEXT NOT NULL,
  contact_person TEXT, phone TEXT, email TEXT, location TEXT,
  payment_terms TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  category_id INTEGER REFERENCES product_categories(id) ON DELETE SET NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  sku TEXT NOT NULL,
  barcode TEXT,
  description TEXT,
  cost_price REAL NOT NULL DEFAULT 0,
  selling_price REAL NOT NULL DEFAULT 0,
  stock_quantity REAL NOT NULL DEFAULT 0,
  min_stock_level REAL NOT NULL DEFAULT 5,
  unit TEXT NOT NULL DEFAULT 'pcs',
  tax_rate REAL NOT NULL DEFAULT 0,
  image_url TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(business_id, sku)
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL,
  quantity REAL NOT NULL,
  previous_quantity REAL NOT NULL,
  new_quantity REAL NOT NULL,
  reference_type TEXT,
  reference_id INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
  purchase_reference TEXT NOT NULL,
  invoice_reference TEXT,
  status TEXT NOT NULL DEFAULT 'received',
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  total_amount REAL NOT NULL DEFAULT 0,
  amount_paid REAL NOT NULL DEFAULT 0,
  received_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  quantity REAL NOT NULL,
  cost_price REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT, email TEXT, location TEXT, notes TEXT,
  credit_limit REAL NOT NULL DEFAULT 0,
  outstanding_balance REAL NOT NULL DEFAULT 0,
  total_purchases REAL NOT NULL DEFAULT 0,
  last_purchase_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS customer_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  receipt_number TEXT NOT NULL,
  subtotal REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0,
  amount_paid REAL NOT NULL DEFAULT 0,
  outstanding_balance REAL NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'paid',
  status TEXT NOT NULL DEFAULT 'completed',
  idempotency_key TEXT UNIQUE,
  sale_date TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(business_id, receipt_number)
);

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  product_name TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit_price REAL NOT NULL DEFAULT 0,
  cost_price REAL NOT NULL DEFAULT 0,
  discount_amount REAL NOT NULL DEFAULT 0,
  tax_amount REAL NOT NULL DEFAULT 0,
  line_total REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sale_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  amount REAL NOT NULL,
  reference TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS expense_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE(business_id, name)
);

CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  category_id INTEGER REFERENCES expense_categories(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  amount REAL NOT NULL,
  payment_method TEXT NOT NULL DEFAULT 'cash',
  expense_date TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  entity_type TEXT,
  entity_id INTEGER,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT,
  phone TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS branch_stock (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(branch_id, product_id)
);
CREATE TABLE IF NOT EXISTS inventory_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  from_branch_id INTEGER NOT NULL REFERENCES branches(id),
  to_branch_id INTEGER NOT NULL REFERENCES branches(id),
  quantity INTEGER NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

const paymentColumns = new Set(db.pragma('table_info(payment_transactions)').map((column) => column.name))
if (!paymentColumns.has('mpesa_merchant_request_id')) {
  db.exec('ALTER TABLE payment_transactions ADD COLUMN mpesa_merchant_request_id TEXT')
}
if (!paymentColumns.has('raw_callback')) {
  db.exec('ALTER TABLE payment_transactions ADD COLUMN raw_callback TEXT')
}

// Add features column to databases created before it existed.
try { db.exec('ALTER TABLE plans ADD COLUMN features TEXT') } catch { /* column already exists */ }

// Per-request business context (set by auth middleware in index.js)
const requestContext = new AsyncLocalStorage()

// Backfill per-branch stock once: give each business's default branch its
// current stock levels (idempotent — only runs while branch_stock is empty).
const branchStockCount = db.prepare('SELECT COUNT(*) AS c FROM branch_stock').get().c
if (branchStockCount === 0) {
  db.prepare(`
    INSERT INTO branch_stock (branch_id, product_id, quantity)
    SELECT b.id, p.id, p.stock_quantity
    FROM products p
    JOIN branches b ON b.business_id = p.business_id
    WHERE b.is_default = 1
      AND NOT EXISTS (SELECT 1 FROM branch_stock bs WHERE bs.branch_id = b.id AND bs.product_id = p.id)
  `).run()
}

// Seed plans (prices configurable in DB, never hardcoded in the frontend).
const PLAN_FEATURES = {
  starter: ['Cash na M-Pesa sales recording', 'Product management', 'Stock tracking', 'Digital receipts', 'Basic reports'],
  standard: ['Kila kitu cha Starter', 'Customer management', 'Credit sales', 'Supplier management', 'Expenses tracking', 'Advanced reports'],
  business: ['Kila kitu cha Standard', 'Multiple employees', 'Employee permissions', 'Stock transfers', 'Multiple branches (limited)', 'Business performance reports'],
  premium: ['Multiple branches', 'Advanced management', 'Consolidated reports', 'Priority support', 'Advanced analytics'],
}
const planCount = db.prepare('SELECT COUNT(*) AS c FROM plans').get().c
if (planCount === 0) {
  const ins = db.prepare(
    'INSERT INTO plans (name, description, monthly_price_kes, max_users, max_branches, storage_mb, support_level, sort_order, features) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const seedPlans = db.transaction((rows) => { for (const r of rows) ins.run(...r) })
  seedPlans([
    ['Mwananchi Starter', 'For small shops getting started', 280, 1, 1, 1024, 'email', 1, JSON.stringify(PLAN_FEATURES.starter)],
    ['Mwananchi Standard', 'For growing shops with credit and suppliers', 480, 1, 1, 2048, 'email', 2, JSON.stringify(PLAN_FEATURES.standard)],
    ['Mwananchi Business', 'For multi-staff, multi-branch operations', 720, 5, 2, 5120, 'chat', 3, JSON.stringify(PLAN_FEATURES.business)],
    ['Mwananchi Premium', 'For chains that need it all', 1000, 999, 999, 50000, 'dedicated', 4, JSON.stringify(PLAN_FEATURES.premium)],
  ])
}
const setPlanPrice = db.prepare('UPDATE plans SET monthly_price_kes = ? WHERE name = ?')
setPlanPrice.run(280, 'Mwananchi Starter')
setPlanPrice.run(480, 'Mwananchi Standard')
setPlanPrice.run(720, 'Mwananchi Business')
setPlanPrice.run(1000, 'Mwananchi Premium')

// One-time, idempotent upgrade of legacy plan rows (Basic/Business/Professional/
// Enterprise → Mwananchi tiers). Matches by legacy name only, so it never
// touches rows an admin already renamed; re-running is a no-op.
const legacyUpgrade = [
  ['Basic', 'Mwananchi Starter', 'For small shops getting started', 280, 1, 1, 1024, 'email', PLAN_FEATURES.starter],
  ['Business', 'Mwananchi Standard', 'For growing shops with credit and suppliers', 480, 1, 1, 2048, 'email', PLAN_FEATURES.standard],
  ['Professional', 'Mwananchi Business', 'For multi-staff, multi-branch operations', 720, 5, 2, 5120, 'chat', PLAN_FEATURES.business],
  ['Enterprise', 'Mwananchi Premium', 'For chains that need it all', 1000, 999, 999, 50000, 'dedicated', PLAN_FEATURES.premium],
]
{
  const upg = db.prepare(
    'UPDATE plans SET name = ?, description = ?, monthly_price_kes = ?, max_users = ?, max_branches = ?, storage_mb = ?, support_level = ?, features = ? WHERE name = ?'
  )
  for (const [oldName, name, description, price, users, branches, storage, support, features] of legacyUpgrade) {
    upg.run(name, description, price, users, branches, storage, support, JSON.stringify(features), oldName)
  }
}

export function runWithContext(ctx, fn) {
  return requestContext.run(ctx, fn)
}

export function getBusiness() {
  const ctxBid = requestContext.getStore()?.businessId
  if (ctxBid) return db.prepare('SELECT * FROM businesses WHERE id = ?').get(ctxBid) ?? null
  return db.prepare('SELECT * FROM businesses ORDER BY id LIMIT 1').get() ?? null
}

export function businessId() {
  const b = getBusiness()
  return b ? b.id : null
}

export function audit(business_id, action, entity_type, entity_id, details) {
  db.prepare('INSERT INTO audit_logs (business_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)')
    .run(business_id, action, entity_type, entity_id, details ? JSON.stringify(details) : null)
}
