import assert from 'node:assert/strict'
import test from 'node:test'
import { createMariaDbDatabase } from '../server/mariadb/database.js'

test('MariaDB async database returns rows and write metadata with bound parameters', async () => {
  const calls = []
  const database = createMariaDbDatabase({
    pool: {
      async execute(sql, values) {
        calls.push([sql, values])
        if (sql.startsWith('SELECT')) return [[{ id: '23', business_id: '7' }], []]
        return [{ insertId: '23', affectedRows: 1 }, []]
      },
    },
  })

  const rows = await database.select('SELECT id FROM products WHERE business_id = ?', [7])
  const result = await database.execute('INSERT INTO products (name) VALUES (?)', ['Tea'])

  assert.deepEqual(rows, [{ id: 23, business_id: 7 }])
  assert.equal(result.insertId, 23)
  assert.equal(result.affectedRows, 1)
  assert.deepEqual(calls, [
    ['SELECT id FROM products WHERE business_id = ?', [7]],
    ['INSERT INTO products (name) VALUES (?)', ['Tea']],
  ])
})

test('MariaDB database refuses unsafe BIGINT conversions instead of rounding IDs', async () => {
  const database = createMariaDbDatabase({
    pool: {
      async execute(sql) {
        if (sql.startsWith('SELECT')) return [[{ id: '9007199254740993' }], []]
        return [{ insertId: '9007199254740993', affectedRows: 1 }, []]
      },
    },
  })

  await assert.rejects(
    database.select('SELECT id FROM products', []),
    /exceeds the JavaScript safe integer range/
  )
  await assert.rejects(
    database.execute('INSERT INTO products (name) VALUES (?)', ['Tea']),
    /exceeds the JavaScript safe integer range/
  )
})

test('MariaDB transaction shares one connection and rolls back failed writes', async () => {
  const calls = []
  const connection = {
    async beginTransaction() { calls.push('begin') },
    async execute(sql, values) {
      calls.push([sql, values])
      if (sql.startsWith('UPDATE')) {
        throw Object.assign(new Error('private SQL and password details'), { code: 'ER_LOCK_DEADLOCK' })
      }
      return [[{ id: 4 }], []]
    },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  const database = createMariaDbDatabase({
    pool: { async getConnection() { return connection } },
  })

  await assert.rejects(
    database.transaction(async (transaction) => {
      const [row] = await transaction.select('SELECT id FROM products WHERE id = ? FOR UPDATE', [4])
      assert.equal(row.id, 4)
      await transaction.execute('UPDATE products SET stock_quantity = ? WHERE id = ?', [9, row.id])
    }),
    (error) => error.code === 'DATABASE_OPERATION_FAILED'
      && !error.message.includes('private SQL')
      && !error.message.includes('password')
  )
  assert.deepEqual(calls.map((call) => Array.isArray(call) ? call[0] : call), [
    'begin',
    'SELECT id FROM products WHERE id = ? FOR UPDATE',
    'UPDATE products SET stock_quantity = ? WHERE id = ?',
    'rollback',
    'release',
  ])
})

test('MariaDB async database rejects incompatible statements before execution', async () => {
  let executeCalls = 0
  const database = createMariaDbDatabase({
    pool: {
      async execute() {
        executeCalls += 1
        return [[], []]
      },
    },
  })

  await assert.rejects(database.select('DELETE FROM products', []), /compatible SQL statement/)
  await assert.rejects(database.execute('SELECT id FROM products', []), /compatible SQL statement/)
  await assert.rejects(database.select('SELECT id FROM products', null), /parameter array/)
  assert.equal(executeCalls, 0)
})

test('MariaDB async database checks and closes its pool once', async () => {
  let queryCalls = 0
  let closeCalls = 0
  const database = createMariaDbDatabase({
    pool: {
      async getConnection() {
        return {
          async query(sql) {
            assert.equal(sql, 'SELECT 1')
            queryCalls += 1
          },
          release() {},
        }
      },
      async end() { closeCalls += 1 },
    },
  })

  await database.check()
  await Promise.all([database.close(), database.close()])

  assert.equal(queryCalls, 1)
  assert.equal(closeCalls, 1)
  await assert.rejects(database.select('SELECT 1', []), /database is closed/)
})
