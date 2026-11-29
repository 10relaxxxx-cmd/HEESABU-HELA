import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'

async function openMigratedDatabase(dbPath) {
  const previousDbPath = process.env.DB_PATH
  try {
    process.env.DB_PATH = dbPath
    const url = new URL(`../server/db.js?support-migration=${randomUUID()}`, import.meta.url)
    return (await import(url.href)).db
  } finally {
    if (previousDbPath === undefined) delete process.env.DB_PATH
    else process.env.DB_PATH = previousDbPath
  }
}

test('support ticket migration is additive, versioned, and preserves existing users and businesses', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'hh-support-migration-'))
  const dbPath = path.join(directory, 'legacy.db')
  const legacyDb = new Database(dbPath)
  legacyDb.exec(`
    CREATE TABLE businesses (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL
    );
  `)
  legacyDb.prepare('INSERT INTO businesses (id, name) VALUES (1, ?)').run('Existing support tenant')
  legacyDb.prepare('INSERT INTO users (id, email, password_hash) VALUES (1, ?, ?)').run(
    'existing@example.test',
    'legacy-hash',
  )
  legacyDb.close()

  let migratedDb
  try {
    migratedDb = await openMigratedDatabase(dbPath)
    assert.deepEqual(migratedDb.prepare('SELECT id, name FROM businesses').get(), {
      id: 1,
      name: 'Existing support tenant',
    })
    assert.deepEqual(migratedDb.prepare('SELECT id, email, password_hash FROM users').get(), {
      id: 1,
      email: 'existing@example.test',
      password_hash: 'legacy-hash',
    })
    assert.equal(migratedDb.prepare(
      'SELECT COUNT(*) AS count FROM support_ticket_migrations WHERE version = 1'
    ).get().count, 1)
    assert.equal(migratedDb.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('support_tickets', 'support_ticket_events')"
    ).get().count, 2)
    migratedDb.close()
    migratedDb = null

    migratedDb = await openMigratedDatabase(dbPath)
    assert.equal(migratedDb.prepare('SELECT COUNT(*) AS count FROM businesses').get().count, 1)
    assert.equal(migratedDb.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1)
    assert.equal(migratedDb.prepare(
      'SELECT COUNT(*) AS count FROM support_ticket_migrations WHERE version = 1'
    ).get().count, 1)
  } finally {
    migratedDb?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
