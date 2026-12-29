import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { closeMariaDbPool, createMariaDbPool } from './pool.js'
import { getMariaDbConfig } from './config.js'
import { INITIAL_SCHEMA_TABLES, runMariaDbMigrations } from './migrate.js'

export const PRODUCTION_MARIADB_DATABASE = 'silverbo_helatrak'
export const PRODUCTION_MARIADB_CONFIRMATION = '--confirm-production-migration'
export const PRODUCTION_MARIADB_MIGRATIONS = Object.freeze([
  Object.freeze({
    version: 1,
    name: 'initial_schema',
    checksum: '2c7eacc1b1283d0c2b86780842101a496e81b933ac32aa265d308e8d2f34366a',
  }),
  Object.freeze({
    version: 2,
    name: 'tenant_integrity',
    checksum: '2cd115f20d9413173fe707c489f336fff663719d51b6227fadd46b97497ed4d1',
  }),
  Object.freeze({
    version: 3,
    name: 'tenant_relationships',
    checksum: '5ef373ab15583d45ec9342a113149b386755f19870e2816206ce6ab42f4181c4',
  }),
  Object.freeze({
    version: 4,
    name: 'seed_subscription_plans',
    checksum: 'b3e26a825a819c6aacc170c7887ce862785340ab55d353b1e4300b1d5a59cb97',
  }),
  Object.freeze({
    version: 5,
    name: 'decimal_branch_stock',
    checksum: 'b4eac3c1e40b21fa9f964f2e641f6f32304e4dad630aa24dbdc6acfb45219412',
  }),
  Object.freeze({
    version: 6,
    name: 'email_otp',
    checksum: 'dee1548b26f03b4bd350cce3b6a0b220da1c7a4fba8d776fd42efc6ee3467167',
  }),
  Object.freeze({
    version: 7,
    name: 'google_oauth',
    checksum: '2ae24508b8333853883a89051b922176bcb724ad16445f6eb09864947aa41694',
  }),
  Object.freeze({
    version: 8,
    name: 'ai_assistant_operations',
    checksum: '910488261480aa750bcf2d2fdb3079b53bde2c61b4c9233857775f8578a442f8',
  }),
])

function safeErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'UNKNOWN'
}

export function validateProductionMigrationInvocation(args, env = process.env) {
  if (!Array.isArray(args) || args.length !== 1 || args[0] !== PRODUCTION_MARIADB_CONFIRMATION) {
    throw new Error(`Pass ${PRODUCTION_MARIADB_CONFIRMATION} to confirm this production migration`)
  }
  if (env.MYSQL_DATABASE !== PRODUCTION_MARIADB_DATABASE) {
    throw new Error(`MYSQL_DATABASE must exactly match ${PRODUCTION_MARIADB_DATABASE}`)
  }
  if (env.MYSQL_USER !== PRODUCTION_MARIADB_DATABASE) {
    throw new Error(`MYSQL_USER must exactly match the approved application user`)
  }
  if (env.MYSQL_HOST !== 'localhost' || String(env.MYSQL_PORT ?? '3306') !== '3306') {
    throw new Error('Production migration requires MYSQL_HOST=localhost and MYSQL_PORT=3306')
  }

  getMariaDbConfig(env)
}

export async function verifyProductionMariaDbTarget(connection) {
  let rows
  try {
    const result = await connection.query(
      'SELECT DATABASE() AS database_name, VERSION() AS server_version, CURRENT_USER() AS `current_user`'
    )
    rows = result[0]
  } catch (error) {
    throw new Error(`Could not verify MariaDB target identity (${safeErrorCode(error)})`)
  }

  const identity = Array.isArray(rows) ? rows[0] : null
  if (identity?.database_name !== PRODUCTION_MARIADB_DATABASE) {
    throw new Error('Connected database identity does not match the approved production database')
  }
  if (typeof identity.server_version !== 'string'
    || !/^10\.11\.20-MariaDB(?:-|$)/i.test(identity.server_version)) {
    throw new Error('Connected server is not MariaDB 10.11.20')
  }
  if (typeof identity.current_user !== 'string'
    || (identity.current_user !== PRODUCTION_MARIADB_DATABASE && !identity.current_user.startsWith(`${PRODUCTION_MARIADB_DATABASE}@`))) {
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
        'MariaDB migration failed and pool shutdown was unsuccessful',
        { cause: operationError }
      )
    }
    throw closeError
  }
  if (operationError) throw operationError
}

export async function runProductionMariaDbMigration({
  args = process.argv.slice(2),
  env = process.env,
  createPool = createMariaDbPool,
  runMigrations = runMariaDbMigrations,
} = {}) {
  validateProductionMigrationInvocation(args, env)

  const pool = createPool(env)
  let applied
  let migrationError
  try {
    applied = await runMigrations(pool, {
      expectedMigrations: PRODUCTION_MARIADB_MIGRATIONS,
      expectedTables: INITIAL_SCHEMA_TABLES,
      verifyTarget: verifyProductionMariaDbTarget,
    })
  } catch (error) {
    migrationError = error
  }

  await closePoolWithoutMaskingFailure(pool, migrationError)
  return applied
}

function redactPassword(message, password) {
  return password ? message.split(password).join('[REDACTED]') : message
}

async function main() {
  try {
    const applied = await runProductionMariaDbMigration()
    if (applied.length) {
      console.log(`Applied MariaDB migrations: ${applied.join(', ')}`)
    } else {
      console.log('MariaDB migrations 001 through 008 are already applied.')
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown migration failure'
    console.error(`MariaDB migration stopped: ${redactPassword(message, process.env.MYSQL_PASSWORD)}`)
    process.exitCode = 1
  }
}

const isMainModule = process.argv[1]
  && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])

if (isMainModule) await main()
