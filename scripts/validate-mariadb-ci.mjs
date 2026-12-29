import assert from 'node:assert/strict'
import { createMariaDbPool } from '../server/mariadb/pool.js'
import { INITIAL_SCHEMA_TABLES, runMariaDbMigrations } from '../server/mariadb/migrate.js'
import { PRODUCTION_MARIADB_MIGRATIONS } from '../server/mariadb/migrate-cli.js'

// Only a disposable, local CI service is accepted. Never run on a hosting server.
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.CI !== 'true') {
  throw new Error('This check requires the disposable GitHub Actions service')
}
const retryMode = process.argv[2] === '--retry'
const target = retryMode ? 'helatrak_ci_retry' : 'helatrak_ci'
const user = 'helatrak_ci'
const env = {
  NODE_ENV: 'test',
  MYSQL_HOST: '127.0.0.1',
  MYSQL_PORT: '33306',
  MYSQL_DATABASE: target,
  MYSQL_USER: user,
  MYSQL_PASSWORD: 'disposable-ci-only',
  MYSQL_SSL: 'false',
}
const pool = createMariaDbPool(env)
async function verifyTarget(connection) {
  const [[identity]] = await connection.query(
    'SELECT DATABASE() AS db, VERSION() AS version, CURRENT_USER() AS account'
  )
  assert.equal(identity.db, target)
  assert.match(identity.version, /^10\.11\.20-MariaDB(?:-|$)/i)
  assert.ok(identity.account.startsWith(user + '@'))
}
try {
  const connection = await pool.getConnection()
  try {
    await verifyTarget(connection)
    const [tables] = await connection.query('SHOW TABLES')
    assert.equal(tables.length, 0, 'Disposable schema must be empty at first run')
  } finally {
    connection.release()
  }

  const options = { expectedMigrations: PRODUCTION_MARIADB_MIGRATIONS,
    expectedTables: INITIAL_SCHEMA_TABLES, verifyTarget }
  if (retryMode) {
    let injected = false
    const wrappedPool = {
      async getConnection() {
        const connection = await pool.getConnection()
        return {
          release: () => connection.release(),
          async query(sql, ...args) {
            if (!injected && sql.startsWith('ALTER TABLE payment_transactions')
              && sql.includes('ADD UNIQUE KEY IF NOT EXISTS payment_transactions_checkout_request_uq')) {
              injected = true
              throw new Error('Injected interruption after payment identifier triggers')
            }
            return connection.query(sql, ...args)
          },
        }
      },
    }
    await assert.rejects(runMariaDbMigrations(wrappedPool, options), /Injected interruption/)
    assert.ok(injected)
    const [partial] = await pool.query('SELECT version, status FROM schema_migrations ORDER BY version')
    assert.deepEqual(partial.map(row => [Number(row.version), row.status]), [[1, 'applied'], [2, 'applying']])
    assert.deepEqual(await runMariaDbMigrations(pool, options), [2, 3, 4, 5, 6, 7, 8])
  } else {
    assert.deepEqual(await runMariaDbMigrations(pool, options), [1, 2, 3, 4, 5, 6, 7, 8])
  }
  assert.deepEqual(await runMariaDbMigrations(pool, options), [], 'Rerun must be idempotent')
  const [tables] = await pool.query('SHOW TABLES')
  assert.deepEqual(tables.map(row => Object.values(row)[0]).sort(),
    ['schema_migrations', ...INITIAL_SCHEMA_TABLES].sort())
  const [history] = await pool.query('SELECT version, name, checksum, status FROM schema_migrations ORDER BY version')
  assert.deepEqual(history.map(row => ({ ...row, version: Number(row.version) })),
    PRODUCTION_MARIADB_MIGRATIONS.map(m => ({ ...m, status: 'applied' })))
  const [columns] = await pool.query("SELECT COLUMN_NAME AS name, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_transactions' AND COLUMN_NAME IN ('mpesa_checkout_request_id_normalized','mpesa_merchant_request_id_normalized','mpesa_receipt_number_normalized')")
  assert.equal(columns.length, 3)
  assert.ok(columns.every(row => !/GENERATED/i.test(row.extra)))
  const [keys] = await pool.query("SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_transactions' AND INDEX_NAME IN ('payment_transactions_checkout_request_uq','payment_transactions_merchant_request_uq','payment_transactions_mpesa_receipt_uq')")
  assert.equal(keys.length, 3)
  assert.ok(keys.every(row => Number(row.nonUnique) === 0))
  const [plans] = await pool.query('SELECT name FROM plans ORDER BY sort_order')
  assert.deepEqual(plans.map(row => row.name), ['Mwananchi Starter', 'Mwananchi Standard', 'Mwananchi Business', 'Mwananchi Premium'])
  console.log('MariaDB 10.11.20: migrations 001–008, schema, checksums, plan seeds and idempotent replay passed.')
} finally {
  await pool.end()
}
