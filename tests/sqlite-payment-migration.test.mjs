import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('SQLite payment schema migration preserves existing payment records', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-payment-migration-'))
  const dbPath = path.join(directory, 'legacy.db')
  const legacyDb = new Database(dbPath)
  legacyDb.exec(`
    CREATE TABLE subscriptions (
      id INTEGER PRIMARY KEY,
      business_id INTEGER NOT NULL,
      plan_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'trial',
      trial_ends_at TEXT,
      current_period_start TEXT,
      current_period_end TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE payment_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL,
      subscription_id INTEGER,
      plan_id INTEGER,
      amount_kes INTEGER NOT NULL DEFAULT 0,
      method TEXT NOT NULL DEFAULT 'mpesa',
      status TEXT NOT NULL DEFAULT 'pending',
      mpesa_checkout_request_id TEXT,
      mpesa_receipt_number TEXT,
      phone_number TEXT,
      idempotency_key TEXT UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO payment_transactions (
      id, business_id, subscription_id, plan_id, amount_kes, method, status,
      mpesa_checkout_request_id, phone_number, idempotency_key
    ) VALUES (7, 3, 5, 2, 480, 'mpesa', 'processing', 'legacy-checkout', '254712345678', 'legacy-idempotency');
  `)
  legacyDb.close()

  const previousDbPath = process.env.DB_PATH
  process.env.DB_PATH = dbPath
  let migratedDb
  try {
    ;({ db: migratedDb } = await import(`../server/db.js?migration-test=${Date.now()}`))
    const columns = new Set(migratedDb.pragma('table_info(payment_transactions)').map((column) => column.name))
    assert.ok(columns.has('mpesa_merchant_request_id'))
    assert.ok(columns.has('raw_callback'))

    const payment = migratedDb.prepare('SELECT * FROM payment_transactions WHERE id = 7').get()
    assert.equal(payment.status, 'processing')
    assert.equal(payment.mpesa_checkout_request_id, 'legacy-checkout')
    assert.equal(payment.idempotency_key, 'legacy-idempotency')
    assert.equal(payment.mpesa_merchant_request_id, null)
    assert.equal(payment.raw_callback, null)
  } finally {
    if (migratedDb) migratedDb.close()
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
