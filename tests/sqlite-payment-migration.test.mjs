import { test } from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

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
    assert.equal(migratedDb.prepare('SELECT version FROM payment_integrity_migrations').get().version, 1)

    const indexes = new Set(migratedDb.pragma('index_list(payment_transactions)').map((index) => index.name))
    assert.ok(indexes.has('payment_transactions_checkout_request_uq'))
    assert.ok(indexes.has('payment_transactions_merchant_request_uq'))
    assert.ok(indexes.has('payment_transactions_mpesa_receipt_uq'))
    assert.throws(() => migratedDb.prepare(`
      INSERT INTO payment_transactions
        (id, business_id, amount_kes, mpesa_checkout_request_id, idempotency_key)
      VALUES (8, 3, 480, 'legacy-checkout', 'different-idempotency')
    `).run(), /UNIQUE constraint failed/)
    migratedDb.prepare(`
      UPDATE payment_transactions
      SET mpesa_merchant_request_id = ?, mpesa_receipt_number = ?
      WHERE id = 7
    `).run('legacy-merchant', 'legacy-receipt')
    assert.throws(() => migratedDb.prepare(`
      INSERT INTO payment_transactions
        (id, business_id, amount_kes, mpesa_merchant_request_id, idempotency_key)
      VALUES (9, 3, 480, 'legacy-merchant', 'merchant-idempotency')
    `).run(), /UNIQUE constraint failed/)
    assert.throws(() => migratedDb.prepare(`
      INSERT INTO payment_transactions
        (id, business_id, amount_kes, mpesa_receipt_number, idempotency_key)
      VALUES (10, 3, 480, 'legacy-receipt', 'receipt-idempotency')
    `).run(), /UNIQUE constraint failed/)
  } finally {
    if (migratedDb) migratedDb.close()
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('payment integrity migration stops safely when existing provider identifiers duplicate', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-payment-duplicates-'))
  const dbPath = path.join(directory, 'duplicates.db')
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
      mpesa_merchant_request_id TEXT,
      mpesa_receipt_number TEXT,
      phone_number TEXT,
      idempotency_key TEXT UNIQUE,
      raw_callback TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO payment_transactions
      (id, business_id, amount_kes, mpesa_checkout_request_id, idempotency_key)
    VALUES (7, 3, 480, 'duplicate-checkout', 'idem-7'),
           (8, 3, 480, 'duplicate-checkout', 'idem-8');
    INSERT INTO payment_transactions
      (id, business_id, amount_kes, mpesa_merchant_request_id, idempotency_key)
    VALUES (9, 3, 480, 'duplicate-merchant', 'idem-9'),
           (10, 3, 480, 'duplicate-merchant', 'idem-10');
    INSERT INTO payment_transactions
      (id, business_id, amount_kes, mpesa_receipt_number, idempotency_key)
    VALUES (11, 3, 480, 'duplicate-receipt', 'idem-11'),
           (12, 3, 480, 'duplicate-receipt', 'idem-12');
  `)
  legacyDb.close()

  try {
    const result = spawnSync(process.execPath, [
      '--input-type=module',
      '-e',
      "import('./server/db.js')",
    ], {
      cwd: process.cwd(),
      env: { ...process.env, DB_PATH: dbPath, NODE_ENV: 'test', SEED_DEMO: '0' },
      encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Cannot apply payment integrity migration v1/)
    assert.match(result.stderr, /payment IDs: 7,8/)
    assert.match(result.stderr, /payment IDs: 9,10/)
    assert.match(result.stderr, /payment IDs: 11,12/)
    assert.doesNotMatch(result.stderr, /duplicate-checkout|duplicate-merchant|duplicate-receipt/)

    const verifyDb = new Database(dbPath, { readonly: true, fileMustExist: true })
    try {
      assert.equal(verifyDb.prepare('SELECT COUNT(*) AS count FROM payment_transactions').get().count, 6)
      assert.equal(verifyDb.prepare('SELECT status FROM payment_transactions WHERE id = 7').get().status, 'pending')
      assert.equal(verifyDb.pragma('table_info(payment_integrity_migrations)').length, 0)
      const indexes = new Set(verifyDb.pragma('index_list(payment_transactions)').map((index) => index.name))
      assert.equal(indexes.has('payment_transactions_checkout_request_uq'), false)
      assert.equal(indexes.has('payment_transactions_merchant_request_uq'), false)
      assert.equal(indexes.has('payment_transactions_mpesa_receipt_uq'), false)
    } finally {
      verifyDb.close()
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
