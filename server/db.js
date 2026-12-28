// HELATRAK backend database layer (SQLite via better-sqlite3).
// Mirrors the PostgreSQL schema in supabase/migrations/0001_initial_schema.sql,
// adapted for a single-tenant fullstack deployment. All financial and inventory
// writes happen inside transactions on the server — never trusted from the client.

import Database from 'better-sqlite3'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertActiveDatabaseProvider, resolveDatabaseProvider } from './db-provider.js'

const activeProvider = resolveDatabaseProvider()
assertActiveDatabaseProvider(activeProvider)
if (activeProvider !== 'sqlite') {
  throw new Error('server/db.js is SQLite-only and cannot be loaded with DB_PROVIDER=mariadb.')
}
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = path.join(__dirname, '..', 'data')
fs.mkdirSync(dataDir, { recursive: true })

const legacyDatabasePath = path.join(dataDir, 'hesabuhela.db')
const databasePath = process.env.DB_PATH || path.join(dataDir, 'helatrak.db')
if (!process.env.DB_PATH && !fs.existsSync(databasePath) && fs.existsSync(legacyDatabasePath)) {
  fs.renameSync(legacyDatabasePath, databasePath)
  for (const suffix of ['-wal', '-shm']) {
    const legacySidecar = `${legacyDatabasePath}${suffix}`
    if (fs.existsSync(legacySidecar)) {
      fs.renameSync(legacySidecar, `${databasePath}${suffix}`)
    }
  }
}
export const db = new Database(databasePath)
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
  reversal_of_movement_id INTEGER REFERENCES inventory_movements(id) ON DELETE RESTRICT,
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
  previous_cost_price REAL,
  line_total REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchase_lifecycle_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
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
  idempotency_key TEXT,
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

CREATE TABLE IF NOT EXISTS customer_opening_balances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  original_balance REAL NOT NULL CHECK (original_balance >= 0),
  remaining_balance REAL NOT NULL CHECK (remaining_balance >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(business_id, customer_id)
);

CREATE TABLE IF NOT EXISTS customer_payment_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  customer_payment_id INTEGER NOT NULL REFERENCES customer_payments(id) ON DELETE RESTRICT,
  sale_id INTEGER REFERENCES sales(id) ON DELETE RESTRICT,
  opening_balance_id INTEGER REFERENCES customer_opening_balances(id) ON DELETE RESTRICT,
  amount REAL NOT NULL CHECK (amount > 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (
    (sale_id IS NOT NULL AND opening_balance_id IS NULL) OR
    (sale_id IS NULL AND opening_balance_id IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS customer_credit_ledger_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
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

db.exec(`
CREATE TABLE IF NOT EXISTS support_ticket_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`)

const supportTicketMigration = db.transaction(() => {
  if (db.prepare('SELECT 1 FROM support_ticket_migrations WHERE version = 1').get()) return

  db.exec(`
    CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_ref TEXT NOT NULL UNIQUE,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
      created_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      contact_name TEXT NOT NULL,
      contact_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('general', 'billing', 'technical', 'account', 'other')),
      priority TEXT NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'URGENT')),
      status TEXT NOT NULL DEFAULT 'OPEN'
        CHECK (status IN ('OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED')),
      idempotency_key TEXT NOT NULL,
      notification_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (notification_status IN ('pending', 'sent', 'failed', 'not_configured')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      UNIQUE (business_id, created_by_user_id, idempotency_key),
      UNIQUE (id, business_id)
    );

    CREATE TABLE IF NOT EXISTS support_ticket_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      business_id INTEGER NOT NULL REFERENCES businesses(id) ON DELETE RESTRICT,
      actor_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      actor_role TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK (event_type IN ('created', 'status_changed', 'response_added')),
      previous_status TEXT,
      new_status TEXT,
      message TEXT,
      idempotency_key TEXT,
      notification_status TEXT NOT NULL DEFAULT 'not_required'
        CHECK (notification_status IN ('not_required', 'pending', 'sent', 'failed', 'not_configured')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (ticket_id, business_id)
        REFERENCES support_tickets(id, business_id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS support_tickets_business_created_idx
      ON support_tickets (business_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS support_ticket_events_history_idx
      ON support_ticket_events (business_id, ticket_id, created_at, id);
    CREATE UNIQUE INDEX IF NOT EXISTS support_ticket_events_idempotency_uq
      ON support_ticket_events (ticket_id, actor_user_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `)
  db.prepare('INSERT INTO support_ticket_migrations (version) VALUES (1)').run()
})
supportTicketMigration.immediate()

const paymentColumns = new Set(db.pragma('table_info(payment_transactions)').map((column) => column.name))
if (!paymentColumns.has('mpesa_merchant_request_id')) {
  db.exec('ALTER TABLE payment_transactions ADD COLUMN mpesa_merchant_request_id TEXT')
}
if (!paymentColumns.has('raw_callback')) {
  db.exec('ALTER TABLE payment_transactions ADD COLUMN raw_callback TEXT')
}

const paymentIntegrityMigration = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_integrity_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `)
  if (db.prepare('SELECT 1 FROM payment_integrity_migrations WHERE version = 1').get()) return

  const identifierColumns = [
    ['checkout request IDs', 'mpesa_checkout_request_id'],
    ['merchant request IDs', 'mpesa_merchant_request_id'],
    ['M-Pesa receipts', 'mpesa_receipt_number'],
  ]
  const conflicts = []
  for (const [label, column] of identifierColumns) {
    const groups = db.prepare(`
      SELECT group_concat(id, ',') AS payment_ids
      FROM payment_transactions
      WHERE ${column} IS NOT NULL AND length(trim(${column})) > 0
      GROUP BY ${column}
      HAVING COUNT(*) > 1
    `).all()
    for (const group of groups) conflicts.push(`${label} (payment IDs: ${group.payment_ids})`)
  }
  if (conflicts.length) {
    const shown = conflicts.slice(0, 20).join('; ')
    const omitted = conflicts.length > 20 ? `; ${conflicts.length - 20} additional duplicate groups omitted` : ''
    throw new Error(`Cannot apply payment integrity migration v1: duplicate identifiers found: ${shown}${omitted}`)
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_checkout_request_uq
      ON payment_transactions (mpesa_checkout_request_id)
      WHERE mpesa_checkout_request_id IS NOT NULL AND length(trim(mpesa_checkout_request_id)) > 0;
    CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_merchant_request_uq
      ON payment_transactions (mpesa_merchant_request_id)
      WHERE mpesa_merchant_request_id IS NOT NULL AND length(trim(mpesa_merchant_request_id)) > 0;
    CREATE UNIQUE INDEX IF NOT EXISTS payment_transactions_mpesa_receipt_uq
      ON payment_transactions (mpesa_receipt_number)
      WHERE mpesa_receipt_number IS NOT NULL AND length(trim(mpesa_receipt_number)) > 0;
  `)
  db.prepare('INSERT INTO payment_integrity_migrations (version) VALUES (1)').run()
})
paymentIntegrityMigration.immediate()

const customerPaymentColumns = new Set(db.pragma('table_info(customer_payments)').map((column) => column.name))
if (!customerPaymentColumns.has('idempotency_key')) {
  db.exec('ALTER TABLE customer_payments ADD COLUMN idempotency_key TEXT')
}

const purchaseLifecycleMigration = db.transaction(() => {
  const purchaseColumns = new Set(db.pragma('table_info(purchase_items)').map((column) => column.name))
  if (!purchaseColumns.has('previous_cost_price')) {
    db.exec('ALTER TABLE purchase_items ADD COLUMN previous_cost_price REAL')
  }
  const movementColumns = new Set(db.pragma('table_info(inventory_movements)').map((column) => column.name))
  if (!movementColumns.has('reversal_of_movement_id')) {
    db.exec('ALTER TABLE inventory_movements ADD COLUMN reversal_of_movement_id INTEGER REFERENCES inventory_movements(id) ON DELETE RESTRICT')
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS purchase_items_purchase_idx
      ON purchase_items (purchase_id);
    CREATE INDEX IF NOT EXISTS inventory_movements_purchase_reference_idx
      ON inventory_movements (business_id, reference_type, reference_id);
    INSERT OR IGNORE INTO purchase_lifecycle_migrations (version) VALUES (1);
  `)
})
purchaseLifecycleMigration.immediate()

db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS customer_payments_business_idempotency_uq
  ON customer_payments (business_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_payments_customer_created_idx
  ON customer_payments (business_id, customer_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS customer_opening_balances_customer_uq
  ON customer_opening_balances (business_id, customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS customer_payment_allocations_payment_sale_uq
  ON customer_payment_allocations (customer_payment_id, sale_id)
  WHERE sale_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS customer_payment_allocations_payment_opening_uq
  ON customer_payment_allocations (customer_payment_id, opening_balance_id)
  WHERE opening_balance_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_payment_allocations_customer_idx
  ON customer_payment_allocations (business_id, customer_id, customer_payment_id);
CREATE INDEX IF NOT EXISTS customer_payment_allocations_sale_idx
  ON customer_payment_allocations (business_id, sale_id);
`)

function migrateCustomerCreditLedger() {
  if (db.prepare('SELECT 1 FROM customer_credit_ledger_migrations WHERE version = 1').get()) return

  const migrate = db.transaction(() => {
    const invalidPayments = db.prepare(`
      SELECT COUNT(*) AS count
      FROM customer_payments p
      LEFT JOIN customers c ON c.id = p.customer_id AND c.business_id = p.business_id
      WHERE c.id IS NULL
    `).get().count
    const invalidSales = db.prepare(`
      SELECT COUNT(*) AS count
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id AND c.business_id = s.business_id
      WHERE s.customer_id IS NOT NULL AND c.id IS NULL
    `).get().count
    if (invalidPayments || invalidSales) {
      throw new Error('Customer credit ledger migration found records with mismatched business ownership.')
    }

    const customers = db.prepare(
      'SELECT id, business_id, outstanding_balance FROM customers ORDER BY business_id, id'
    ).all()
    const salesQuery = db.prepare(`
      SELECT id, total, amount_paid, outstanding_balance, sale_date
      FROM sales
      WHERE business_id = ? AND customer_id = ? AND status != 'voided'
      ORDER BY sale_date ASC, id ASC
    `)
    const paymentsQuery = db.prepare(`
      SELECT id, amount, created_at
      FROM customer_payments
      WHERE business_id = ? AND customer_id = ?
      ORDER BY created_at ASC, id ASC
    `)
    const insertOpening = db.prepare(`
      INSERT INTO customer_opening_balances
        (business_id, customer_id, original_balance, remaining_balance)
      VALUES (?, ?, ?, ?)
    `)
    const insertAllocation = db.prepare(`
      INSERT INTO customer_payment_allocations
        (business_id, customer_id, customer_payment_id, sale_id, opening_balance_id, amount, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    const updateSale = db.prepare(`
      UPDATE sales
      SET amount_paid = ?, outstanding_balance = ?, payment_status = ?
      WHERE id = ? AND business_id = ?
    `)
    const updateOpening = db.prepare(`
      UPDATE customer_opening_balances
      SET remaining_balance = ?, updated_at = datetime('now')
      WHERE id = ? AND business_id = ? AND customer_id = ?
    `)

    for (const customer of customers) {
      const currentBalance = Number(customer.outstanding_balance)
      if (!Number.isFinite(currentBalance) || currentBalance < 0) {
        throw new Error(`Customer ${customer.id} has an invalid outstanding balance; manual reconciliation is required.`)
      }

      const sales = salesQuery.all(customer.business_id, customer.id).map((sale) => ({
        ...sale,
        total: Number(sale.total),
        outstanding: Number(sale.outstanding_balance),
      }))
      const payments = paymentsQuery.all(customer.business_id, customer.id).map((payment) => ({
        ...payment,
        amount: Number(payment.amount),
      }))
      if (sales.some((sale) => !Number.isFinite(sale.total) ||
        !Number.isFinite(sale.outstanding) || sale.outstanding < 0 || sale.outstanding > sale.total) ||
        payments.some((payment) => !Number.isFinite(payment.amount) || payment.amount <= 0)) {
        throw new Error(`Customer ${customer.id} has invalid historical sale or repayment data; manual reconciliation is required.`)
      }

      const salesOutstanding = sales.reduce((sum, sale) => sum + sale.outstanding, 0)
      const historicalPayments = payments.reduce((sum, payment) => sum + payment.amount, 0)
      const originalOpeningBalance = currentBalance + historicalPayments - salesOutstanding
      const tolerance = Number.EPSILON *
        Math.max(1, Math.abs(currentBalance), Math.abs(historicalPayments), Math.abs(salesOutstanding)) * 8
      if (originalOpeningBalance < -tolerance) {
        throw new Error(`Customer ${customer.id} has historical balances that cannot be reconciled automatically.`)
      }

      let openingBalanceId = null
      let openingRemaining = Math.max(0, originalOpeningBalance)
      if (openingRemaining > 0) {
        openingBalanceId = Number(insertOpening.run(
          customer.business_id,
          customer.id,
          openingRemaining,
          openingRemaining,
        ).lastInsertRowid)
      }

      let saleIndex = 0
      for (const payment of payments) {
        let unallocated = payment.amount
        while (unallocated > 0 && saleIndex < sales.length) {
          const sale = sales[saleIndex]
          if (sale.outstanding <= 0) {
            saleIndex++
            continue
          }
          const allocation = Math.min(unallocated, sale.outstanding)
          sale.outstanding -= allocation
          unallocated -= allocation
          insertAllocation.run(
            customer.business_id,
            customer.id,
            payment.id,
            sale.id,
            null,
            allocation,
            payment.created_at,
          )
          if (sale.outstanding <= tolerance) {
            sale.outstanding = 0
            saleIndex++
          }
        }

        if (unallocated > 0) {
          if (!openingBalanceId) {
            throw new Error(`Customer ${customer.id} historical repayments exceed available opening balance.`)
          }
          if (unallocated > openingRemaining + tolerance) {
            throw new Error(`Customer ${customer.id} historical opening balance cannot cover recorded repayments.`)
          }
          const allocation = Math.min(unallocated, openingRemaining)
          insertAllocation.run(
            customer.business_id,
            customer.id,
            payment.id,
            null,
            openingBalanceId,
            allocation,
            payment.created_at,
          )
          openingRemaining -= allocation
          unallocated -= allocation
        }
        if (unallocated > tolerance) {
          throw new Error(`Customer ${customer.id} has an unallocated historical repayment.`)
        }
      }

      for (const sale of sales) {
        const outstanding = sale.outstanding <= tolerance ? 0 : sale.outstanding
        const amountPaid = sale.total - outstanding
        const status = outstanding === 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid'
        updateSale.run(amountPaid, outstanding, status, sale.id, customer.business_id)
      }
      if (openingBalanceId) {
        updateOpening.run(openingRemaining, openingBalanceId, customer.business_id, customer.id)
      }

      const reconciledSales = sales.reduce((sum, sale) => sum + sale.outstanding, 0)
      if (Math.abs(reconciledSales + openingRemaining - currentBalance) > tolerance) {
        throw new Error(`Customer ${customer.id} credit balances could not be reconciled without data loss.`)
      }
    }

    db.prepare('INSERT INTO customer_credit_ledger_migrations (version) VALUES (1)').run()
  })
  migrate.immediate()
}

migrateCustomerCreditLedger()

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
