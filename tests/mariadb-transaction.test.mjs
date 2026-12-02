import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeMariaDbError, withMariaDbTransaction } from '../server/mariadb/transaction.js'

function createPool(connection) {
  return {
    async getConnection() {
      return connection
    },
  }
}

test('MariaDB transaction executes all work on one acquired connection and commits', async () => {
  const calls = []
  const connection = {
    async beginTransaction() { calls.push('begin') },
    async execute(sql, values) { calls.push(['execute', sql, values]); return [[{ id: 8 }], []] },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  const result = await withMariaDbTransaction(createPool(connection), async (transaction) => {
    const [rows] = await transaction.execute('SELECT id FROM products WHERE id = ?', [8])
    return rows[0].id
  })

  assert.equal(result, 8)
  assert.deepEqual(calls.map((call) => Array.isArray(call) ? call[0] : call), [
    'begin', 'execute', 'commit', 'release',
  ])
})

test('MariaDB transaction rolls back failed work and releases its connection', async () => {
  const calls = []
  const connection = {
    async beginTransaction() { calls.push('begin') },
    async execute() { calls.push('execute'); throw new Error('should not execute') },
    async commit() { calls.push('commit') },
    async rollback() { calls.push('rollback') },
    release() { calls.push('release') },
  }
  const expected = new Error('application validation failed')

  await assert.rejects(
    withMariaDbTransaction(createPool(connection), async () => { throw expected }),
    (error) => error === expected
  )
  assert.deepEqual(calls, ['begin', 'rollback', 'release'])
})

test('MariaDB transactions sanitize constraint errors without exposing driver messages', async () => {
  const original = Object.assign(new Error('duplicate key value: private payload'), { code: 'ER_DUP_ENTRY' })
  const safe = sanitizeMariaDbError(original)
  assert.equal(safe.message, 'A record with the same unique identifier already exists.')
  assert.equal(safe.code, 'DUPLICATE_RECORD')
  assert.equal(safe.message.includes('private payload'), false)

  const connection = {
    async beginTransaction() {},
    async execute() { throw original },
    async commit() {},
    async rollback() {},
    release() {},
  }
  await assert.rejects(
    withMariaDbTransaction(createPool(connection), (transaction) =>
      transaction.execute('INSERT INTO records (id) VALUES (?)', [1])),
    (error) => error.code === 'DUPLICATE_RECORD'
      && error.message === 'A record with the same unique identifier already exists.'
  )
})

test('MariaDB transaction rejects invalid SQL input and still rolls back', async () => {
  let rolledBack = false
  let released = false
  const connection = {
    async beginTransaction() {},
    async execute() { throw new Error('must not execute') },
    async commit() {},
    async rollback() { rolledBack = true },
    release() { released = true },
  }
  await assert.rejects(
    withMariaDbTransaction(createPool(connection), (transaction) => transaction.execute('', [])),
    /requires SQL text and a parameter array/
  )
  assert.equal(rolledBack, true)
  assert.equal(released, true)
})

test('MariaDB transaction rolls back when work throws a non-Error value', async () => {
  let rolledBack = false
  const connection = {
    async beginTransaction() {},
    async execute() { throw new Error('must not execute') },
    async commit() {},
    async rollback() { rolledBack = true },
    release() {},
  }

  await assert.rejects(
    withMariaDbTransaction(createPool(connection), () => { throw null }),
    /non-Error value/
  )
  assert.equal(rolledBack, true)
})
