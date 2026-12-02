import {
  checkMariaDbConnection,
  closeMariaDbPool,
  createMariaDbPool,
} from './pool.js'
import { sanitizeMariaDbError, withMariaDbTransaction } from './transaction.js'

const SELECT_STATEMENT = /^\s*(?:SELECT|WITH)\b/i
const WRITE_STATEMENT = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i

function assertStatement(sql, values, pattern, operation) {
  if (typeof sql !== 'string' || !pattern.test(sql)) {
    throw new TypeError(`MariaDB ${operation} requires a compatible SQL statement`)
  }
  if (!Array.isArray(values)) {
    throw new TypeError(`MariaDB ${operation} requires a parameter array`)
  }
}

function safeInteger(value, field) {
  let integer
  if (typeof value === 'bigint') {
    integer = value
  } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
    integer = BigInt(value)
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    integer = BigInt(value)
  } else {
    throw new TypeError(`MariaDB returned an invalid ${field}`)
  }

  if (integer < 0n || integer > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`MariaDB ${field} exceeds the JavaScript safe integer range`)
  }
  return Number(integer)
}

function normalizeRows(rows) {
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    const normalized = { ...row }
    for (const [field, value] of Object.entries(normalized)) {
      if (/^(?:id|[a-z][a-z0-9_]*_id|[a-z][a-z0-9]*Id)$/i.test(field)
        && (typeof value === 'string' || typeof value === 'bigint')) {
        normalized[field] = safeInteger(value, field)
      }
    }
    return normalized
  })
}

function normalizeWriteHeader(header) {
  const normalized = { ...header }
  for (const field of ['insertId', 'affectedRows', 'changedRows']) {
    if (normalized[field] !== undefined) {
      normalized[field] = safeInteger(normalized[field], field)
    }
  }
  return normalized
}

async function selectWith(execute, sql, values) {
  assertStatement(sql, values, SELECT_STATEMENT, 'select')
  let result
  try {
    result = await execute(sql, values)
  } catch (error) {
    throw sanitizeMariaDbError(error, { driverFailure: true })
  }
  const [rows] = result
  if (!Array.isArray(rows)) {
    throw new Error('MariaDB select returned an invalid result')
  }
  return normalizeRows(rows)
}

async function writeWith(execute, sql, values) {
  assertStatement(sql, values, WRITE_STATEMENT, 'execute')
  let result
  try {
    result = await execute(sql, values)
  } catch (error) {
    throw sanitizeMariaDbError(error, { driverFailure: true })
  }
  const [header] = result
  if (!header || Array.isArray(header)) {
    throw new Error('MariaDB execute returned an invalid write result')
  }
  return normalizeWriteHeader(header)
}

export function createMariaDbDatabase({ env = process.env, pool: suppliedPool } = {}) {
  const pool = suppliedPool ?? createMariaDbPool(env)
  let closePromise

  function assertOpen() {
    if (closePromise) throw new Error('MariaDB database is closed')
  }

  return Object.freeze({
    async select(sql, values = []) {
      assertOpen()
      return selectWith((statement, parameters) => pool.execute(statement, parameters), sql, values)
    },

    async execute(sql, values = []) {
      assertOpen()
      return writeWith((statement, parameters) => pool.execute(statement, parameters), sql, values)
    },

    async transaction(operation) {
      assertOpen()
      if (typeof operation !== 'function') {
        throw new TypeError('MariaDB transaction operation must be a function')
      }
      return withMariaDbTransaction(pool, (connection) => operation(Object.freeze({
        select(sql, values = []) {
          return selectWith((statement, parameters) => connection.execute(statement, parameters), sql, values)
        },
        execute(sql, values = []) {
          return writeWith((statement, parameters) => connection.execute(statement, parameters), sql, values)
        },
      })))
    },

    async check() {
      assertOpen()
      return checkMariaDbConnection(pool)
    },

    close() {
      if (!closePromise) closePromise = closeMariaDbPool(pool)
      return closePromise
    },
  })
}
