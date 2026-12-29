import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HOSTPINNACLE_READONLY_CONFIRMATION,
  validateReadOnlyVerification,
  verifyHostPinnacleDatabase,
} from '../server/mariadb/verify-readonly.js'

function validEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    DB_PROVIDER: 'mariadb',
    MYSQL_HOST: 'localhost',
    MYSQL_PORT: '3306',
    MYSQL_DATABASE: 'silverbo_helatrak',
    MYSQL_USER: 'silverbo_helatrak',
    MYSQL_PASSWORD: 'local-test-password',
    ...overrides,
  }
}

function mockPool({
  serverVersion = '10.11.20-MariaDB-cll-lve',
  database = 'silverbo_helatrak',
  currentUser = 'silverbo_helatrak@localhost',
  tables = [],
  queryError,
} = {}) {
  const state = { queries: [], released: 0, closed: 0 }
  const connection = {
    async query(sql) {
      state.queries.push(sql)
      if (queryError) throw queryError
      if (sql.startsWith('SELECT VERSION()')) return [[{ server_version: serverVersion }], []]
      if (sql.startsWith('SELECT DATABASE()')) return [[{ database_name: database }], []]
      if (sql.startsWith('SELECT CURRENT_USER()')) return [[{ current_user: currentUser }], []]
      if (sql === 'SHOW TABLES') {
        return [tables.map((table) => ({ Tables_in_silverbo_helatrak: table })), []]
      }
      throw new Error('Unexpected SQL statement')
    },
    release() {
      state.released += 1
    },
  }
  const pool = {
    async getConnection() {
      return connection
    },
    async end() {
      state.closed += 1
    },
  }
  return { pool, state }
}

test('read-only verification accepts only the exact production HostPinnacle target', async () => {
  assert.equal(validateReadOnlyVerification(
    [HOSTPINNACLE_READONLY_CONFIRMATION],
    validEnv()
  ), undefined)
  assert.throws(
    () => validateReadOnlyVerification([HOSTPINNACLE_READONLY_CONFIRMATION], validEnv({
      MYSQL_DATABASE: 'other_database',
    })),
    /does not match the approved HostPinnacle target/
  )
  assert.throws(
    () => validateReadOnlyVerification([HOSTPINNACLE_READONLY_CONFIRMATION], validEnv({
      MYSQL_USER: 'other_user',
    })),
    /does not match the approved HostPinnacle target/
  )
  assert.throws(
    () => validateReadOnlyVerification([HOSTPINNACLE_READONLY_CONFIRMATION], validEnv({
      MYSQL_HOST: 'remote.example.test',
    })),
    /does not match the approved HostPinnacle target/
  )
  assert.throws(
    () => validateReadOnlyVerification([HOSTPINNACLE_READONLY_CONFIRMATION], validEnv({
      MYSQL_PORT: '3307',
    })),
    /does not match the approved HostPinnacle target/
  )
  assert.throws(
    () => validateReadOnlyVerification([HOSTPINNACLE_READONLY_CONFIRMATION], validEnv({
      DB_PROVIDER: 'sqlite',
    })),
    /DB_PROVIDER=mariadb/
  )
  assert.throws(
    () => validateReadOnlyVerification([], validEnv()),
    /confirm-hostpinnacle-readonly/
  )

  let poolCreated = false
  await assert.rejects(
    verifyHostPinnacleDatabase({
      args: [HOSTPINNACLE_READONLY_CONFIRMATION],
      env: validEnv({ MYSQL_HOST: 'remote.example.test' }),
      createPool() {
        poolCreated = true
        throw new Error('Pool must not be created for a rejected target')
      },
    }),
    /does not match the approved HostPinnacle target/
  )
  assert.equal(poolCreated, false)
})

test('read-only verification runs only the four approved queries and closes resources', async () => {
  const { pool, state } = mockPool({ tables: ['users', 'businesses'] })
  const result = await verifyHostPinnacleDatabase({
    args: [HOSTPINNACLE_READONLY_CONFIRMATION],
    env: validEnv(),
    createPool: () => pool,
  })

  assert.deepEqual(state.queries, [
    'SELECT VERSION() AS server_version',
    'SELECT DATABASE() AS database_name',
    'SELECT CURRENT_USER() AS `current_user`',
    'SHOW TABLES',
  ])
  assert.deepEqual(result, {
    serverVersion: '10.11.20-MariaDB-cll-lve',
    database: 'silverbo_helatrak',
    currentUser: 'silverbo_helatrak@localhost',
    tableCount: 2,
    tables: ['users', 'businesses'],
  })
  assert.equal(state.released, 1)
  assert.equal(state.closed, 1)
})

test('read-only verification rejects unexpected identities and still closes the pool', async () => {
  const cases = [
    [{ database: 'silverbo_hesabuhela' }, /does not match the approved HostPinnacle database/],
    [{ database: 'other_database' }, /does not match the approved HostPinnacle database/],
    [{ serverVersion: '10.11.19-MariaDB' }, /not MariaDB 10\.11\.20/],
    [{ currentUser: 'unapproved_user@localhost' }, /does not match the approved application user/],
  ]

  for (const [options, expectedError] of cases) {
    const { pool, state } = mockPool(options)
    await assert.rejects(
      verifyHostPinnacleDatabase({
        args: [HOSTPINNACLE_READONLY_CONFIRMATION],
        env: validEnv(),
        createPool: () => pool,
      }),
      expectedError
    )
    assert.equal(state.released, 1)
    assert.equal(state.closed, 1)
  }
})

test('read-only verification sanitizes connection errors and closes the pool', async () => {
  const { pool, state } = mockPool({
    queryError: Object.assign(new Error('private connection details'), { code: 'ECONNREFUSED' }),
  })
  await assert.rejects(
    verifyHostPinnacleDatabase({
      args: [HOSTPINNACLE_READONLY_CONFIRMATION],
      env: validEnv(),
      createPool: () => pool,
    }),
    (error) => error.message.includes('ECONNREFUSED')
      && !error.message.includes('private connection details')
      && !error.message.includes('local-test-password')
  )
  assert.equal(state.released, 1)
  assert.equal(state.closed, 1)
})
