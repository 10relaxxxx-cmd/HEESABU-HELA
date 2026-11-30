import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertActiveDatabaseProvider, resolveDatabaseProvider } from '../server/db-provider.js'
import { getMariaDbConfig } from '../server/mariadb/config.js'
import {
  checkMariaDbConnection,
  closeMariaDbPool,
  createMariaDbPool,
} from '../server/mariadb/pool.js'

function validMariaDbEnv(overrides = {}) {
  return {
    MYSQL_HOST: 'localhost',
    MYSQL_PORT: '3306',
    MYSQL_DATABASE: 'hesabu_test',
    MYSQL_USER: 'hesabu_test_user',
    MYSQL_PASSWORD: randomBytes(32).toString('hex'),
    MYSQL_SSL: 'false',
    ...overrides,
  }
}

test('SQLite remains the default and only active database provider', () => {
  assert.equal(resolveDatabaseProvider({}), 'sqlite')
  assert.equal(resolveDatabaseProvider({ DB_PROVIDER: 'sqlite' }), 'sqlite')
  assert.equal(assertActiveDatabaseProvider('sqlite'), 'sqlite')
  assert.equal(resolveDatabaseProvider({ DB_PROVIDER: 'mariadb' }), 'mariadb')
  assert.throws(() => assertActiveDatabaseProvider('mariadb'), /preparation-only/)
  assert.throws(() => resolveDatabaseProvider({ DB_PROVIDER: 'postgres' }), /Unsupported DB_PROVIDER/)
})

test('application startup rejects MariaDB before opening a SQLite database', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-db-provider-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const dbPath = path.join(directory, 'must-not-be-created.db')
  const dbModuleUrl = new URL('../server/db.js', import.meta.url).href
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(dbModuleUrl)})`],
    {
      env: { ...process.env, DB_PROVIDER: 'mariadb', DB_PATH: dbPath },
      encoding: 'utf8',
    }
  )

  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /MariaDB is preparation-only/)
  assert.equal(fs.existsSync(dbPath), false)
})

test('MariaDB configuration validates required fields and safe pool defaults', () => {
  const env = validMariaDbEnv()
  const config = getMariaDbConfig(env)
  assert.equal(config.host, 'localhost')
  assert.equal(config.port, 3306)
  assert.equal(config.database, 'hesabu_test')
  assert.equal(config.user, 'hesabu_test_user')
  assert.equal(config.password.length, 64)
  assert.equal(config.ssl, false)
  assert.equal(config.waitForConnections, true)
  assert.equal(config.connectionLimit, 5)
  assert.equal(config.multipleStatements, false)
  assert.equal(config.decimalNumbers, false)

  const sslConfig = getMariaDbConfig(validMariaDbEnv({ MYSQL_SSL: 'true' }))
  assert.deepEqual(sslConfig.ssl, { rejectUnauthorized: true })
})

test('MariaDB configuration rejects missing credentials and invalid ports or SSL values', () => {
  for (const key of ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD']) {
    const env = validMariaDbEnv()
    delete env[key]
    assert.throws(() => getMariaDbConfig(env), new RegExp(`${key} is required`))
  }

  for (const port of ['', '0', '65536', '3306x']) {
    assert.throws(
      () => getMariaDbConfig(validMariaDbEnv({ MYSQL_PORT: port })),
      /MYSQL_PORT must be an integer between 1 and 65535/
    )
  }
  assert.throws(
    () => getMariaDbConfig(validMariaDbEnv({ MYSQL_SSL: 'sometimes' })),
    /MYSQL_SSL must be "true" or "false"/
  )
})

test('MariaDB pool creation is explicit and can be tested without opening a connection', () => {
  const env = validMariaDbEnv()
  let observedConfig
  const expectedPool = {}
  const pool = createMariaDbPool(env, {
    createPool(config) {
      observedConfig = config
      return expectedPool
    },
  })

  assert.equal(pool, expectedPool)
  assert.equal(observedConfig.host, 'localhost')
  assert.equal(observedConfig.password === env.MYSQL_PASSWORD, true)
})

test('MariaDB connectivity failures are sanitized and acquired connections are released', async () => {
  let released = 0
  const pool = {
    async getConnection() {
      return {
        async query() {
          const error = new Error('connection details must not be surfaced')
          error.code = 'ECONNREFUSED'
          throw error
        },
        release() {
          released += 1
        },
      }
    },
  }

  await assert.rejects(
    checkMariaDbConnection(pool),
    (error) => error.message === 'MariaDB connection check failed (ECONNREFUSED)'
  )
  assert.equal(released, 1)
})

test('MariaDB pool shutdown awaits the driver and surfaces close failures', async () => {
  let closed = false
  await closeMariaDbPool({
    async end() {
      closed = true
    },
  })
  assert.equal(closed, true)

  await assert.rejects(
    closeMariaDbPool({
      async end() {
        const error = new Error('private connection details')
        error.code = 'ECONNRESET'
        throw error
      },
    }),
    (error) => error.message === 'MariaDB pool shutdown failed (ECONNRESET)'
  )
})
