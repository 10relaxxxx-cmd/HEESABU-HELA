import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

async function openMigratedDatabase(dbPath) {
  const previousDbPath = process.env.DB_PATH
  try {
    process.env.DB_PATH = dbPath
    const url = new URL(`../server/db.js?purchase-migration=${randomUUID()}`, import.meta.url)
    return (await import(url.href)).db
  } finally {
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
  }
}

test('purchase lifecycle migration adds reversal metadata without losing legacy rows', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'hh-purchase-migration-'))
  const dbPath = path.join(directory, 'legacy.db')
  const legacyDb = new Database(dbPath)
  legacyDb.exec(`
    CREATE TABLE businesses (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE branches (
      id INTEGER PRIMARY KEY,
      business_id INTEGER,
      name TEXT,
      is_default INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, business_id INTEGER, business_name TEXT);
    CREATE TABLE products (
      id INTEGER PRIMARY KEY,
      business_id INTEGER,
      name TEXT,
      sku TEXT,
      cost_price REAL,
      stock_quantity REAL
    );
    CREATE TABLE purchases (
      id INTEGER PRIMARY KEY,
      business_id INTEGER,
      branch_id INTEGER,
      supplier_id INTEGER,
      purchase_reference TEXT,
      invoice_reference TEXT,
      status TEXT,
      payment_status TEXT,
      total_amount REAL,
      amount_paid REAL,
      received_date TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE purchase_items (
      id INTEGER PRIMARY KEY,
      purchase_id INTEGER,
      product_id INTEGER,
      quantity REAL,
      cost_price REAL,
      line_total REAL
    );
    CREATE TABLE inventory_movements (
      id INTEGER PRIMARY KEY,
      business_id INTEGER,
      branch_id INTEGER,
      product_id INTEGER,
      movement_type TEXT,
      quantity REAL,
      previous_quantity REAL,
      new_quantity REAL,
      reference_type TEXT,
      reference_id INTEGER,
      notes TEXT,
      created_at TEXT
    );
  `)
  legacyDb.prepare('INSERT INTO businesses (id, name) VALUES (1, ?)').run('Legacy purchase shop')
  legacyDb.prepare(`
    INSERT INTO products (id, business_id, name, sku, cost_price, stock_quantity)
    VALUES (1, 1, 'Legacy item', 'LEGACY-1', 17, 8)
  `).run()
  legacyDb.prepare(`
    INSERT INTO purchases
      (id, business_id, purchase_reference, status, payment_status, total_amount, amount_paid, created_at)
    VALUES (1, 1, 'LEGACY-PO-1', 'received', 'unpaid', 136, 0, '2025-01-02 10:00:00')
  `).run()
  legacyDb.prepare(`
    INSERT INTO purchase_items (id, purchase_id, product_id, quantity, cost_price, line_total)
    VALUES (1, 1, 1, 8, 17, 136)
  `).run()
  legacyDb.prepare(`
    INSERT INTO inventory_movements
      (id, business_id, product_id, movement_type, quantity, previous_quantity, new_quantity, reference_type, reference_id, notes, created_at)
    VALUES (1, 1, 1, 'received', 8, 0, 8, 'purchase', 1, 'Legacy receipt', '2025-01-02 10:00:00')
  `).run()
  legacyDb.close()

  const migratedDb = await openMigratedDatabase(dbPath)
  try {
    const item = migratedDb.prepare('SELECT * FROM purchase_items WHERE id = 1').get()
    const movement = migratedDb.prepare('SELECT * FROM inventory_movements WHERE id = 1').get()
    assert.equal(item.purchase_id, 1)
    assert.equal(Number(item.quantity), 8)
    assert.equal(Number(item.cost_price), 17)
    assert.equal(Number(item.line_total), 136)
    assert.equal(item.previous_cost_price, null)
    assert.equal(movement.reference_type, 'purchase')
    assert.equal(movement.reference_id, 1)
    assert.equal(movement.reversal_of_movement_id, null)
    assert.equal(Number(migratedDb.prepare('SELECT stock_quantity FROM products WHERE id = 1').get().stock_quantity), 8)
    assert.equal(migratedDb.prepare(
      'SELECT COUNT(*) AS count FROM purchase_lifecycle_migrations WHERE version = 1'
    ).get().count, 1)
  } finally {
    migratedDb.close()
  }

  const reopenedDb = await openMigratedDatabase(dbPath)
  try {
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS count FROM purchase_items').get().count, 1)
    assert.equal(reopenedDb.prepare('SELECT COUNT(*) AS count FROM inventory_movements').get().count, 1)
    assert.equal(reopenedDb.prepare(
      'SELECT COUNT(*) AS count FROM purchase_lifecycle_migrations WHERE version = 1'
    ).get().count, 1)
  } finally {
    reopenedDb.close()
  }
})
