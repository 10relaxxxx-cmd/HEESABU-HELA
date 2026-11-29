import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

test('credit ledger migration preserves historic repayments and opening balances', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'hh-credit-ledger-'))
  const dbPath = path.join(directory, 'legacy.db')
  const legacyDb = new Database(dbPath)
  legacyDb.exec(`
    CREATE TABLE businesses (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      credit_limit REAL NOT NULL DEFAULT 0,
      outstanding_balance REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE customer_payments (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      customer_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'cash',
      reference TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE sales (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      customer_id INTEGER,
      total REAL NOT NULL,
      amount_paid REAL NOT NULL DEFAULT 0,
      outstanding_balance REAL NOT NULL DEFAULT 0,
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      status TEXT NOT NULL DEFAULT 'completed',
      sale_date TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `)
  legacyDb.prepare('INSERT INTO businesses (id, name) VALUES (1, ?)').run('Legacy business')
  legacyDb.prepare(`
    INSERT INTO customers (id, business_id, name, credit_limit, outstanding_balance)
    VALUES (1, 1, 'Legacy customer', 1000, 400)
  `).run()
  legacyDb.prepare(`
    INSERT INTO sales
      (id, business_id, customer_id, total, amount_paid, outstanding_balance, payment_status)
    VALUES (1, 1, 1, 1000, 0, 1000, 'unpaid')
  `).run()
  const insertPayment = legacyDb.prepare(`
    INSERT INTO customer_payments (id, business_id, customer_id, amount, reference, created_at)
    VALUES (?, 1, 1, ?, ?, ?)
  `)
  insertPayment.run(1, 600, 'HIST-1', '2024-01-01 10:00:00')
  insertPayment.run(2, 150, 'HIST-2', '2024-01-02 10:00:00')
  legacyDb.close()

  const previousDbPath = process.env.DB_PATH
  let migratedDb
  try {
    process.env.DB_PATH = dbPath
    const moduleUrl = new URL(`../server/db.js?migration-test=${randomUUID()}`, import.meta.url)
    migratedDb = (await import(moduleUrl.href)).db
  } finally {
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
  }

  try {
    const customer = migratedDb.prepare('SELECT outstanding_balance FROM customers WHERE id = 1').get()
    const sale = migratedDb.prepare(`
      SELECT total, amount_paid, outstanding_balance, payment_status
      FROM sales WHERE id = 1
    `).get()
    const openingBalance = migratedDb.prepare(`
      SELECT original_balance, remaining_balance
      FROM customer_opening_balances WHERE customer_id = 1 AND business_id = 1
    `).get()
    const payments = migratedDb.prepare(`
      SELECT id, amount, reference, idempotency_key
      FROM customer_payments ORDER BY id
    `).all()
    const allocations = migratedDb.prepare(`
      SELECT customer_payment_id, sale_id, opening_balance_id, amount
      FROM customer_payment_allocations ORDER BY customer_payment_id
    `).all()

    assert.equal(Number(customer.outstanding_balance), 400)
    assert.equal(Number(sale.total), 1000)
    assert.equal(Number(sale.amount_paid), 750)
    assert.equal(Number(sale.outstanding_balance), 250)
    assert.equal(sale.payment_status, 'partial')
    assert.deepEqual({
      original: Number(openingBalance.original_balance),
      remaining: Number(openingBalance.remaining_balance),
    }, { original: 150, remaining: 150 })
    assert.deepEqual(payments.map(({ id, amount, reference }) => [
      id,
      Number(amount),
      reference,
    ]), [
      [1, 600, 'HIST-1'],
      [2, 150, 'HIST-2'],
    ])
    assert.ok(payments.every((payment) => payment.idempotency_key == null))
    assert.deepEqual(allocations.map((allocation) => [
      allocation.customer_payment_id,
      allocation.sale_id,
      allocation.opening_balance_id,
      Number(allocation.amount),
    ]), [
      [1, 1, null, 600],
      [2, 1, null, 150],
    ])
  } finally {
    migratedDb.close()
  }
})
