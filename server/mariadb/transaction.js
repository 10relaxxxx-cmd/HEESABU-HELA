function databaseErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'UNKNOWN'
}

function normalizeThrownValue(error) {
  return error instanceof Error
    ? error
    : new Error('MariaDB transaction failed with a non-Error value')
}

export function sanitizeMariaDbError(error, { driverFailure = false } = {}) {
  if (['DATABASE_OPERATION_FAILED', 'DUPLICATE_RECORD', 'RELATED_RECORD_CONFLICT'].includes(error?.code)) {
    return error
  }
  const code = databaseErrorCode(error)
  if (code === 'ER_DUP_ENTRY') {
    return Object.assign(new Error('A record with the same unique identifier already exists.'), {
      code: 'DUPLICATE_RECORD',
    })
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_ROW_IS_REFERENCED_2') {
    return Object.assign(new Error('The operation conflicts with a related record.'), {
      code: 'RELATED_RECORD_CONFLICT',
    })
  }
  if (driverFailure || code.startsWith('ER_') || code.startsWith('ECONN')) {
    return Object.assign(new Error(`MariaDB operation failed (${code}).`), {
      code: 'DATABASE_OPERATION_FAILED',
    })
  }
  return error
}

export async function withMariaDbTransaction(pool, operation) {
  if (typeof operation !== 'function') {
    throw new TypeError('MariaDB transaction operation must be a function')
  }

  let connection
  try {
    connection = await pool.getConnection()
  } catch (error) {
    throw sanitizeMariaDbError(error, { driverFailure: true })
  }

  let transactionStarted = false
  let result
  let operationError
  let operationFailed = false
  try {
    await connection.beginTransaction()
    transactionStarted = true
  } catch (error) {
    operationError = sanitizeMariaDbError(error, { driverFailure: true })
    operationFailed = true
  }

  if (!operationFailed) {
    const transaction = Object.freeze({
      async execute(sql, values = []) {
        if (typeof sql !== 'string' || !sql.trim() || !Array.isArray(values)) {
          throw new TypeError('MariaDB execute requires SQL text and a parameter array')
        }
        try {
          return await connection.execute(sql, values)
        } catch (error) {
          throw sanitizeMariaDbError(error, { driverFailure: true })
        }
      }
    })
    try {
      result = await operation(transaction)
    } catch (error) {
      operationError = normalizeThrownValue(error)
      operationFailed = true
    }
  }

  if (!operationFailed) {
    try {
      await connection.commit()
      transactionStarted = false
    } catch (error) {
      operationError = sanitizeMariaDbError(error, { driverFailure: true })
      operationFailed = true
    }
  }

  if (operationFailed && transactionStarted) {
    try {
      await connection.rollback()
    } catch (rollbackError) {
      operationError = new AggregateError(
        [operationError, sanitizeMariaDbError(rollbackError, { driverFailure: true })],
        'MariaDB transaction failed and rollback was unsuccessful'
      )
    }
  }

  try {
    connection.release()
  } catch (releaseError) {
    const safeReleaseError = sanitizeMariaDbError(releaseError, { driverFailure: true })
    if (operationFailed) {
      throw new AggregateError(
        [operationError, safeReleaseError],
        'MariaDB transaction failed and connection cleanup was unsuccessful'
      )
    }
    throw safeReleaseError
  }

  if (operationFailed) throw operationError
  return result
}
