import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import test from 'node:test'
import {
  PRODUCTION_MARIADB_CONFIRMATION,
  PRODUCTION_MARIADB_DATABASE,
  PRODUCTION_MARIADB_MIGRATIONS,
  runProductionMariaDbMigration,
  validateProductionMigrationInvocation,
  verifyProductionMariaDbTarget,
} from '../server/mariadb/migrate-cli.js'
import { runMariaDbMigrations } from '../server/mariadb/migrate.js'

function validEnv(overrides = {}) {
  return {
    MYSQL_HOST: 'localhost',
    MYSQL_PORT: '3306',
    MYSQL_DATABASE: PRODUCTION_MARIADB_DATABASE,
    MYSQL_USER: PRODUCTION_MARIADB_DATABASE,
    MYSQL_PASSWORD: 'local-test-password',
    MYSQL_SSL: 'false',
    ...overrides,
  }
}

function identityConnection(overrides = {}) {
  return {
    async query() {
      return [[{
        database_name: PRODUCTION_MARIADB_DATABASE,
        server_version: '10.11.20-MariaDB-cll-lve',
        current_user: `${PRODUCTION_MARIADB_DATABASE}@localhost`,
        ...overrides,
      }], []]
    },
  }
}

test('production migration requires the exact confirmation flag and target configuration', () => {
  assert.throws(() => validateProductionMigrationInvocation([], validEnv()), /confirm-production-migration/)
  assert.throws(
    () => validateProductionMigrationInvocation(
      [PRODUCTION_MARIADB_CONFIRMATION],
      validEnv({ MYSQL_DATABASE: `${PRODUCTION_MARIADB_DATABASE} ` })
    ),
    /must exactly match/
  )
  assert.throws(
    () => validateProductionMigrationInvocation(
      [PRODUCTION_MARIADB_CONFIRMATION],
      validEnv({ MYSQL_HOST: '127.0.0.1' })
    ),
    /MYSQL_HOST=localhost/
  )
  assert.throws(
    () => validateProductionMigrationInvocation(
      [PRODUCTION_MARIADB_CONFIRMATION],
      validEnv({ MYSQL_USER: 'different_user' })
    ),
    /MYSQL_USER must exactly match/
  )
})

test('production migration manifest pins all canonical SQL checksums', async () => {
  const migrationsDir = new URL('../server/mariadb/migrations/', import.meta.url)
  for (const migration of PRODUCTION_MARIADB_MIGRATIONS) {
    const file = new URL(`${String(migration.version).padStart(3, '0')}_${migration.name}.sql`, migrationsDir)
    const sql = (await fs.readFile(file, 'utf8')).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    assert.equal(createHash('sha256').update(sql).digest('hex'), migration.checksum)
  }
})

test('production target verification checks selected database and MariaDB patch version', async () => {
  await verifyProductionMariaDbTarget(identityConnection())
  await assert.rejects(
    verifyProductionMariaDbTarget(identityConnection({ database_name: 'wrong_database' })),
    /does not match the approved production database/
  )
  await assert.rejects(
    verifyProductionMariaDbTarget(identityConnection({ server_version: '10.11.19-MariaDB' })),
    /not MariaDB 10.11.20/
  )

  await assert.rejects(verifyProductionMariaDbTarget(identityConnection({ database_name: 'silverbo_hesabuhela' })), /does not match the approved production database/)
  await assert.rejects(verifyProductionMariaDbTarget(identityConnection({ current_user: 'wrong_user@localhost' })), /does not match the approved application user/)

  const failingConnection = {
    async query() {
      throw Object.assign(new Error('private connection details'), { code: 'ECONNREFUSED' })
    },
  }
  await assert.rejects(
    verifyProductionMariaDbTarget(failingConnection),
    (error) => error.message === 'Could not verify MariaDB target identity (ECONNREFUSED)'
      && !error.message.includes('private connection details')
  )
})

test('production migration verifies target, pins migrations 001 through 008, and closes the pool', async () => {
  let closed = 0
  let receivedOptions
  const pool = {
    async end() { closed += 1 },
  }

  const applied = await runProductionMariaDbMigration({
    args: [PRODUCTION_MARIADB_CONFIRMATION],
    env: validEnv(),
    createPool() { return pool },
    async runMigrations(actualPool, options) {
      assert.equal(actualPool, pool)
      receivedOptions = options
      await options.verifyTarget(identityConnection())
      return [1, 2, 3, 4, 5, 6, 7, 8]
    },
  })

  assert.deepEqual(applied, [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(receivedOptions.expectedMigrations, PRODUCTION_MARIADB_MIGRATIONS)
  assert.ok(receivedOptions.expectedTables.includes('businesses'))
  assert.equal(closed, 1)
})

test('production migration closes its pool and propagates migration failures', async () => {
  let closed = 0
  const expectedError = new Error('preflight blocked migration')

  await assert.rejects(
    runProductionMariaDbMigration({
      args: [PRODUCTION_MARIADB_CONFIRMATION],
      env: validEnv(),
      createPool() {
        return { async end() { closed += 1 } }
      },
      async runMigrations() {
        throw expectedError
      },
    }),
    (error) => error === expectedError
  )
  assert.equal(closed, 1)
})

test('production migration closes the pool when connected target identity is rejected', async () => {
  let closed = 0

  await assert.rejects(
    runProductionMariaDbMigration({
      args: [PRODUCTION_MARIADB_CONFIRMATION],
      env: validEnv(),
      createPool() {
        return { async end() { closed += 1 } }
      },
      async runMigrations(_pool, options) {
        await options.verifyTarget(identityConnection({ database_name: 'wrong_database' }))
        throw new Error('migration runner must stop after identity rejection')
      },
    }),
    /does not match the approved production database/
  )
  assert.equal(closed, 1)
})

test('production migration does not create a pool when confirmation is missing', async () => {
  let created = false
  await assert.rejects(
    runProductionMariaDbMigration({
      args: [],
      env: validEnv(),
      createPool() {
        created = true
        return { async end() {} }
      },
    }),
    /confirm-production-migration/
  )
  assert.equal(created, false)
})

test('production migration closes its pool if MariaDB connection acquisition fails', async () => {
  let connectionAttempts = 0
  let closeCalls = 0
  const pool = {
    async getConnection() {
      connectionAttempts += 1
      throw new Error('must not acquire a connection')
    },
    async end() { closeCalls += 1 },
  }

  await assert.rejects(
    runProductionMariaDbMigration({
      args: [PRODUCTION_MARIADB_CONFIRMATION],
      env: validEnv(),
      createPool() { return pool },
      runMigrations: runMariaDbMigrations,
    }),
    /must not acquire a connection/
  )
  assert.equal(connectionAttempts, 1)
  assert.equal(closeCalls, 1)
})
