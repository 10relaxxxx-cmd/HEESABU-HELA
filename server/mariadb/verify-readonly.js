import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { closeMariaDbPool, createMariaDbPool } from './pool.js'
import { getMariaDbConfig } from './config.js'

export const HOSTPINNACLE_READONLY_CONFIRMATION = '--confirm-hostpinnacle-readonly'
export const HOSTPINNACLE_DATABASE = 'silverbo_hesabuhela'
export const HOSTPINNACLE_USER = 'silverbo_hesabuhela'

function safeErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'UNKNOWN'
}

export function validateReadOnlyVerification(args, env = process.env) {
  if (!Array.isArray(args)
    || args.length !== 1
    || args[0] !== HOSTPINNACLE_READONLY_CONFIRMATION) {
    throw new Error(`Pass ${HOSTPINNACLE_READONLY_CONFIRMATION} to confirm this read-only check`)
  }
  if (String(env.NODE_ENV ?? '').trim().toLowerCase() !== 'production') {
    throw new Error('Read-only HostPinnacle verification requires NODE_ENV=production')
  }
  if (String(env.DB_PROVIDER ?? '').trim().toLowerCase() !== 'mariadb') {
    throw new Error('Read-only HostPinnacle verification requires DB_PROVIDER=mariadb')
  }
  if (env.MYSQL_HOST !== 'localhost'
    || String(env.MYSQL_PORT ?? '3306') !== '3306'
    || env.MYSQL_DATABASE !== HOSTPINNACLE_DATABASE
    || env.MYSQL_USER !== HOSTPINNACLE_USER) {
    throw new Error('MariaDB configuration does not match the approved HostPinnacle target')
  }

  getMariaDbConfig(env)
}

function assertVerifiedTarget({ serverVersion, database, currentUser }) {
  if (database !== HOSTPINNACLE_DATABASE) {
    throw new Error('Connected database does not match the approved HostPinnacle database')
  }
  if (typeof serverVersion !== 'string'
    || !/^10\.11\.19-MariaDB(?:-|$)/i.test(serverVersion)) {
    throw new Error('Connected server is not MariaDB 10.11.19')
  }
  if (typeof currentUser !== 'string'
    || (currentUser !== HOSTPINNACLE_USER && !currentUser.startsWith(`${HOSTPINNACLE_USER}@`))) {
    throw new Error('Authenticated MariaDB user does not match the approved application user')
  }
}

async function closePoolWithoutMaskingFailure(pool, operationError) {
  try {
    await closeMariaDbPool(pool)
  } catch (closeError) {
    if (operationError) {
      throw new AggregateError(
        [operationError, closeError],
        'Read-only MariaDB verification failed and pool shutdown was unsuccessful',
        { cause: operationError }
      )
    }
    throw closeError
  }
  if (operationError) throw operationError
}

export async function verifyHostPinnacleDatabase({
  args = process.argv.slice(2),
  env = process.env,
  createPool = createMariaDbPool,
} = {}) {
  validateReadOnlyVerification(args, env)

  const pool = createPool(env)
  let connection
  let result
  let verificationError

  try {
    connection = await pool.getConnection()
    const [[versionRow]] = await connection.query('SELECT VERSION() AS server_version')
    const [[databaseRow]] = await connection.query('SELECT DATABASE() AS database_name')
    const [[userRow]] = await connection.query('SELECT CURRENT_USER() AS current_user')
    const [tableRows] = await connection.query('SHOW TABLES')

    const tableNames = tableRows.map((row) => Object.values(row)[0])
    result = {
      serverVersion: versionRow?.server_version,
      database: databaseRow?.database_name,
      currentUser: userRow?.current_user,
      tableCount: tableNames.length,
      tables: tableNames,
    }
    assertVerifiedTarget(result)
  } catch (error) {
    verificationError = error instanceof Error && !error.code
      ? error
      : new Error(`Read-only MariaDB verification failed (${safeErrorCode(error)})`)
  } finally {
    try {
      connection?.release()
    } catch (error) {
      if (!verificationError) {
        verificationError = new Error(`MariaDB connection release failed (${safeErrorCode(error)})`)
      }
    }
  }

  await closePoolWithoutMaskingFailure(pool, verificationError)
  return result
}

async function main() {
  try {
    const result = await verifyHostPinnacleDatabase()
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown verification failure'
    console.error(`Read-only MariaDB verification stopped: ${message}`)
    process.exitCode = 1
  }
}

const isMainModule = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])

if (isMainModule) await main()
