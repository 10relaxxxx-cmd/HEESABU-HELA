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

function validSmtpEnv() {
  return {
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'test@example.test',
    SMTP_PASS: randomBytes(32).toString('hex'),
    SMTP_FROM: 'test@example.test',
    EMAIL_OTP_SECRET: randomBytes(32).toString('hex'),
  }
}

test('SQLite remains development-only and production cannot fall back to it', () => {
  assert.equal(resolveDatabaseProvider({}), 'sqlite')
  assert.equal(resolveDatabaseProvider({ DB_PROVIDER: 'sqlite' }), 'sqlite')
  assert.equal(assertActiveDatabaseProvider('sqlite', { NODE_ENV: 'development' }), 'sqlite')
  assert.equal(resolveDatabaseProvider({ DB_PROVIDER: 'mariadb' }), 'mariadb')
  assert.throws(() => assertActiveDatabaseProvider('sqlite', { NODE_ENV: 'production' }), /Production requires DB_PROVIDER=mariadb/)
  assert.throws(() => assertActiveDatabaseProvider('sqlite', { NODE_ENV: 'Production' }), /Production requires DB_PROVIDER=mariadb/)
  assert.equal(assertActiveDatabaseProvider('mariadb', { NODE_ENV: 'production' }), 'mariadb')
  assert.equal(assertActiveDatabaseProvider('mariadb', { NODE_ENV: 'development' }), 'mariadb')
  assert.throws(() => resolveDatabaseProvider({ DB_PROVIDER: 'postgres' }), /Unsupported DB_PROVIDER/)
})

test('MariaDB application startup validates MariaDB config without opening SQLite', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-db-provider-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const dbPath = path.join(directory, 'must-not-be-created.db')
  const indexModuleUrl = new URL('../server/index.js', import.meta.url).href
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(indexModuleUrl)})`],
    {
      env: {
        ...process.env,
        ...validSmtpEnv(),
        DB_PROVIDER: 'mariadb',
        AUTH_PROVIDER: 'express',
        DB_PATH: dbPath,
        MYSQL_HOST: '',
        MYSQL_DATABASE: '',
        MYSQL_USER: '',
        MYSQL_PASSWORD: '',
      },
      encoding: 'utf8',
    }
  )

  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /MYSQL_HOST is required/)
  assert.equal(fs.existsSync(dbPath), false)
})

test('MariaDB startup fails closed when the configured database is unavailable', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-db-unavailable-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const dbPath = path.join(directory, 'must-not-be-created.db')
  const indexModuleUrl = new URL('../server/index.js', import.meta.url).href
  const secret = randomBytes(32).toString('hex')
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(indexModuleUrl)})`],
    {
      env: {
        ...process.env,
        ...validSmtpEnv(),
        NODE_ENV: 'test',
        DB_PROVIDER: 'mariadb',
        AUTH_PROVIDER: 'express',
        DB_PATH: dbPath,
        MYSQL_HOST: 'localhost',
        MYSQL_PORT: '1',
        MYSQL_DATABASE: 'silverbo_helatrak',
        MYSQL_USER: 'silverbo_helatrak',
        MYSQL_PASSWORD: secret,
        MYSQL_SSL: 'false',
      },
      encoding: 'utf8',
    }
  )

  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /MariaDB connection check failed/)
  assert.doesNotMatch(child.stderr, new RegExp(secret))
  assert.equal(fs.existsSync(dbPath), false)
})

test('production startup rejects the SQLite default before creating a database file', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-prod-db-provider-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const dbPath = path.join(directory, 'must-not-be-created.db')
  const dbModuleUrl = new URL('../server/db.js', import.meta.url).href
  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', `await import(${JSON.stringify(dbModuleUrl)})`],
    {
      env: { ...process.env, NODE_ENV: 'production', DB_PROVIDER: 'sqlite', DB_PATH: dbPath },
      encoding: 'utf8',
    }
  )

  assert.notEqual(child.status, 0)
  assert.match(child.stderr, /Production requires DB_PROVIDER=mariadb/)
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
  assert.equal(config.dateStrings, true)
  assert.equal(config.supportBigNumbers, true)
  assert.equal(config.bigNumberStrings, false)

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
  assert.throws(
    () => getMariaDbConfig(validMariaDbEnv({ MYSQL_DATABASE: 'silverbo_hesabuhela' })),
    /legacy HELATRAK database is not an allowed/
  )
  assert.throws(
    () => getMariaDbConfig(validMariaDbEnv({ MYSQL_DATABASE: 'silverbo_vickadmin' })),
    /portfolio database is not an allowed/
  )
  assert.throws(
    () => getMariaDbConfig(validMariaDbEnv({
      NODE_ENV: 'production',
      MYSQL_DATABASE: 'hesabu_test',
    })),
    /approved database and application user/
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
