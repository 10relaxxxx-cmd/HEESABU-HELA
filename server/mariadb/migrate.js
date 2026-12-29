import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const defaultMigrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')
const migrationFilePattern = /^(\d+)_([a-z0-9_]+)\.sql$/
const migrationLockName = 'helatrak_schema_migration'
const PRODUCTION_DATABASE = 'silverbo_helatrak'
const FORBIDDEN_DATABASES = new Set(['silverbo_vickadmin', 'silverbo_hesabuhela'])

export const INITIAL_SCHEMA_TABLES = Object.freeze([
  'businesses',
  'business_members',
  'branches',
  'plans',
  'subscriptions',
  'payment_transactions',
  'product_categories',
  'suppliers',
  'products',
  'inventory_movements',
  'purchases',
  'purchase_items',
  'purchase_lifecycle_migrations',
  'customers',
  'customer_payments',
  'sales',
  'sale_items',
  'sale_payments',
  'customer_opening_balances',
  'customer_payment_allocations',
  'customer_credit_ledger_migrations',
  'expense_categories',
  'expenses',
  'notifications',
  'audit_logs',
  'users',
  'sessions',
  'google_oauth_states',
  'branch_stock',
  'inventory_transfers',
  'support_ticket_migrations',
  'support_tickets',
  'support_ticket_events',
  'payment_integrity_migrations',
  'assistant_operations',
])

export function splitSqlStatements(sql) {
  const statements = []
  let statement = ''
  let quote = null

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]
    if (quote) {
      statement += character
      if (character === '\\' && quote !== '`' && index + 1 < sql.length) {
        statement += sql[index + 1]
        index += 1
      } else if (character === quote) {
        if (sql[index + 1] === quote && quote !== '`') {
          statement += sql[index + 1]
          index += 1
        } else {
          quote = null
        }
      }
      continue
    }

    if (character === "'" || character === '"' || character === '`') {
      quote = character
      statement += character
    } else if (character === ';') {
      if (statement.trim()) statements.push(statement.trim())
      statement = ''
    } else {
      statement += character
    }
  }

  if (quote) throw new Error('Unterminated quoted value in MariaDB migration')
  if (statement.trim()) statements.push(statement.trim())
  return statements
}

async function loadMigrations(migrationsDir) {
  const fileNames = (await fs.readdir(migrationsDir))
    .filter((fileName) => migrationFilePattern.test(fileName))
    .sort((left, right) => Number(left.match(migrationFilePattern)[1]) - Number(right.match(migrationFilePattern)[1]))
  const migrations = await Promise.all(fileNames.map(async (fileName) => {
    const [, version, name] = fileName.match(migrationFilePattern)
    const sql = await fs.readFile(path.join(migrationsDir, fileName), 'utf8')
    const checksumSql = sql.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    return {
      version: Number(version),
      name,
      checksum: createHash('sha256').update(checksumSql).digest('hex'),
      legacyChecksum: createHash('sha256').update(sql).digest('hex'),
      statements: splitSqlStatements(sql),
    }
  }))

  if (new Set(migrations.map((migration) => migration.version)).size !== migrations.length) {
    throw new Error('MariaDB migration filenames must have unique numeric versions')
  }
  if (migrations.some((migration, index) => migration.version !== index + 1)) {
    throw new Error('MariaDB migration versions must be contiguous and start at 001')
  }
  if (migrations.some((migration) => migration.version < 1 || !migration.statements.length)) {
    throw new Error('MariaDB migrations require a positive version and at least one SQL statement')
  }
  return migrations
}

async function readRows(connection, sql, values = []) {
  const [rows] = await connection.query(sql, values)
  if (!Array.isArray(rows)) throw new Error('MariaDB metadata query returned an invalid result')
  return rows
}

function safeMigrationErrorCode(error) {
  return typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : 'UNKNOWN'
}

async function readExistingTargetTables(connection) {
  const rows = await readRows(
    connection,
    `SELECT table_name AS table_name
     FROM information_schema.tables
     WHERE table_schema = DATABASE()`
  )
  return new Set(rows.map((row) => row.table_name))
}

async function assertMigrationTarget(connection, { requireProductionTarget }) {
  const rows = await readRows(
    connection,
    'SELECT DATABASE() AS database_name, VERSION() AS server_version'
  )
  const identity = rows[0]
  if (!identity || typeof identity.database_name !== 'string'
    || FORBIDDEN_DATABASES.has(identity.database_name.toLowerCase())) {
    throw new Error('MariaDB migration target identity is missing or forbidden')
  }
  if (requireProductionTarget && identity.database_name !== PRODUCTION_DATABASE) {
    throw new Error('MariaDB migration runner requires the approved production database')
  }
  if (typeof identity.server_version !== 'string'
    || !/^10\.11\.\d+-MariaDB(?:-|$)/i.test(identity.server_version)) {
    throw new Error('MariaDB migrations require MariaDB 10.11')
  }
}

function parseForeignKeyAdds(statement) {
  const table = statement.match(/^\s*ALTER\s+TABLE\s+`?([a-z0-9_]+)`?/i)?.[1]
  if (!table) return []
  const constraints = []
  const pattern = /ADD\s+CONSTRAINT\s+`?([a-z0-9_]+)`?\s+FOREIGN\s+KEY\s*\(([^)]*)\)\s+REFERENCES\s+`?([a-z0-9_]+)`?\s*\(([^)]*)\)(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION))?/gi
  for (const match of statement.matchAll(pattern)) {
    const columns = (value) => value.split(',').map((column) => column.trim().replace(/`/g, '').toLowerCase())
    constraints.push({
      name: match[1],
      table: table.toLowerCase(),
      columns: columns(match[2]),
      referencedTable: match[3].toLowerCase(),
      referencedColumns: columns(match[4]),
      deleteRule: (match[5] ?? 'RESTRICT').replace(/\s+/g, ' ').toUpperCase(),
    })
  }
  return constraints
}

async function assertForeignKeyStatementResumable(connection, statement) {
  const expected = parseForeignKeyAdds(statement)
  if (!expected.length) return false
  const names = expected.map((constraint) => constraint.name)
  const placeholders = names.map(() => '?').join(', ')
  const rows = await readRows(
    connection,
    `SELECT key_usage.CONSTRAINT_NAME AS constraint_name,
       key_usage.COLUMN_NAME AS column_name,
       key_usage.REFERENCED_TABLE_NAME AS referenced_table_name,
       key_usage.REFERENCED_COLUMN_NAME AS referenced_column_name,
       key_usage.ORDINAL_POSITION AS ordinal_position,
       referential.DELETE_RULE AS delete_rule
     FROM information_schema.KEY_COLUMN_USAGE AS key_usage
     JOIN information_schema.REFERENTIAL_CONSTRAINTS AS referential
       ON referential.CONSTRAINT_SCHEMA = key_usage.CONSTRAINT_SCHEMA
       AND referential.CONSTRAINT_NAME = key_usage.CONSTRAINT_NAME
       AND referential.TABLE_NAME = key_usage.TABLE_NAME
     WHERE key_usage.CONSTRAINT_SCHEMA = DATABASE()
       AND key_usage.TABLE_NAME = ?
       AND key_usage.CONSTRAINT_NAME IN (${placeholders})
     ORDER BY key_usage.CONSTRAINT_NAME, key_usage.ORDINAL_POSITION`,
    [expected[0].table, ...names]
  )

  if (!rows.length) return false
  const rowsByConstraint = new Map()
  for (const row of rows) {
    const key = String(row.constraint_name).toLowerCase()
    const constraintRows = rowsByConstraint.get(key) ?? []
    constraintRows.push(row)
    rowsByConstraint.set(key, constraintRows)
  }
  for (const constraint of expected) {
    const actual = rowsByConstraint.get(constraint.name.toLowerCase())
    if (!actual || actual.length !== constraint.columns.length) {
      throw new Error(
        `MariaDB migration cannot safely resume; constraint ${constraint.name} is partially applied`
      )
    }
    const columnsMatch = actual.every((row, index) =>
      String(row.column_name).toLowerCase() === constraint.columns[index]
      && String(row.referenced_table_name).toLowerCase() === constraint.referencedTable
      && String(row.referenced_column_name).toLowerCase() === constraint.referencedColumns[index]
      && String(row.delete_rule).toUpperCase() === constraint.deleteRule
    )
    if (!columnsMatch) {
      throw new Error(
        `MariaDB migration cannot safely resume; constraint ${constraint.name} differs from its migration definition`
      )
    }
  }
  return true
}

const tenantIntegrityPreflightQueries = [
  ['sales.branch_id', `SELECT sale.id FROM sales AS sale
    LEFT JOIN branches AS branch ON branch.id = sale.branch_id
    WHERE sale.branch_id IS NOT NULL
      AND (branch.id IS NULL OR sale.business_id <> branch.business_id) LIMIT 20`],
  ['sales.customer_id', `SELECT sale.id FROM sales AS sale
    LEFT JOIN customers AS customer ON customer.id = sale.customer_id
    WHERE sale.customer_id IS NOT NULL
      AND (customer.id IS NULL OR sale.business_id <> customer.business_id) LIMIT 20`],
  ['purchases.branch_id', `SELECT purchase.id FROM purchases AS purchase
    LEFT JOIN branches AS branch ON branch.id = purchase.branch_id
    WHERE purchase.branch_id IS NOT NULL
      AND (branch.id IS NULL OR purchase.business_id <> branch.business_id) LIMIT 20`],
  ['purchases.supplier_id', `SELECT purchase.id FROM purchases AS purchase
    LEFT JOIN suppliers AS supplier ON supplier.id = purchase.supplier_id
    WHERE purchase.supplier_id IS NOT NULL
      AND (supplier.id IS NULL OR purchase.business_id <> supplier.business_id) LIMIT 20`],
  ['sale_items.product_id', `SELECT item.id FROM sale_items AS item
    LEFT JOIN sales AS sale ON sale.id = item.sale_id
    LEFT JOIN products AS product ON product.id = item.product_id
    WHERE sale.id IS NULL OR product.id IS NULL OR sale.business_id <> product.business_id LIMIT 20`],
  ['purchase_items.product_id', `SELECT item.id FROM purchase_items AS item
    LEFT JOIN purchases AS purchase ON purchase.id = item.purchase_id
    LEFT JOIN products AS product ON product.id = item.product_id
    WHERE purchase.id IS NULL OR product.id IS NULL OR purchase.business_id <> product.business_id LIMIT 20`],
  ['expenses.branch_id', `SELECT expense.id FROM expenses AS expense
    LEFT JOIN branches AS branch ON branch.id = expense.branch_id
    WHERE expense.branch_id IS NOT NULL
      AND (branch.id IS NULL OR expense.business_id <> branch.business_id) LIMIT 20`],
  ['expenses.category_id', `SELECT expense.id FROM expenses AS expense
    LEFT JOIN expense_categories AS category ON category.id = expense.category_id
    WHERE expense.category_id IS NOT NULL
      AND (category.id IS NULL OR expense.business_id <> category.business_id) LIMIT 20`],
  ['branch_stock.branch_id/product_id', `SELECT stock.id FROM branch_stock AS stock
    LEFT JOIN branches AS branch ON branch.id = stock.branch_id
    LEFT JOIN products AS product ON product.id = stock.product_id
    WHERE branch.id IS NULL OR product.id IS NULL
      OR branch.business_id <> product.business_id LIMIT 20`],
  ['payment_transactions.mpesa_checkout_request_id', `SELECT id FROM payment_transactions
    WHERE mpesa_checkout_request_id IS NOT NULL
      AND (mpesa_checkout_request_id <> TRIM(mpesa_checkout_request_id)
        OR mpesa_checkout_request_id REGEXP '^[[:space:]]|[[:space:]]$'
        OR TRIM(mpesa_checkout_request_id) = '') LIMIT 20`],
  ['payment_transactions.mpesa_merchant_request_id', `SELECT id FROM payment_transactions
    WHERE mpesa_merchant_request_id IS NOT NULL
      AND (mpesa_merchant_request_id <> TRIM(mpesa_merchant_request_id)
        OR mpesa_merchant_request_id REGEXP '^[[:space:]]|[[:space:]]$'
        OR TRIM(mpesa_merchant_request_id) = '') LIMIT 20`],
  ['payment_transactions.mpesa_receipt_number', `SELECT id FROM payment_transactions
    WHERE mpesa_receipt_number IS NOT NULL
      AND (mpesa_receipt_number <> TRIM(mpesa_receipt_number)
        OR mpesa_receipt_number REGEXP '^[[:space:]]|[[:space:]]$'
        OR TRIM(mpesa_receipt_number) = '') LIMIT 20`],
  ['payment_transactions.duplicate_checkout_identifier', `SELECT payment.id
    FROM payment_transactions AS payment
    JOIN (
      SELECT TRIM(mpesa_checkout_request_id) AS normalized
      FROM payment_transactions
      WHERE mpesa_checkout_request_id IS NOT NULL
        AND TRIM(mpesa_checkout_request_id) <> ''
      GROUP BY TRIM(mpesa_checkout_request_id)
      HAVING COUNT(*) > 1
    ) AS duplicates ON TRIM(payment.mpesa_checkout_request_id) = duplicates.normalized
    LIMIT 20`],
  ['payment_transactions.duplicate_merchant_identifier', `SELECT payment.id
    FROM payment_transactions AS payment
    JOIN (
      SELECT TRIM(mpesa_merchant_request_id) AS normalized
      FROM payment_transactions
      WHERE mpesa_merchant_request_id IS NOT NULL
        AND TRIM(mpesa_merchant_request_id) <> ''
      GROUP BY TRIM(mpesa_merchant_request_id)
      HAVING COUNT(*) > 1
    ) AS duplicates ON TRIM(payment.mpesa_merchant_request_id) = duplicates.normalized
    LIMIT 20`],
  ['payment_transactions.duplicate_receipt', `SELECT payment.id
    FROM payment_transactions AS payment
    JOIN (
      SELECT TRIM(mpesa_receipt_number) AS normalized
      FROM payment_transactions
      WHERE mpesa_receipt_number IS NOT NULL
        AND TRIM(mpesa_receipt_number) <> ''
      GROUP BY TRIM(mpesa_receipt_number)
      HAVING COUNT(*) > 1
    ) AS duplicates ON TRIM(payment.mpesa_receipt_number) = duplicates.normalized
    LIMIT 20`],
]

const tenantRelationshipPreflightQueries = [
  ['products.category_id', `SELECT product.id FROM products AS product
    LEFT JOIN product_categories AS category ON category.id = product.category_id
    WHERE product.category_id IS NOT NULL
      AND (category.id IS NULL OR product.business_id <> category.business_id) LIMIT 20`],
  ['products.supplier_id', `SELECT product.id FROM products AS product
    LEFT JOIN suppliers AS supplier ON supplier.id = product.supplier_id
    WHERE product.supplier_id IS NOT NULL
      AND (supplier.id IS NULL OR product.business_id <> supplier.business_id) LIMIT 20`],
  ['inventory_movements.branch_id', `SELECT movement.id FROM inventory_movements AS movement
    LEFT JOIN branches AS branch ON branch.id = movement.branch_id
    WHERE movement.branch_id IS NOT NULL
      AND (branch.id IS NULL OR movement.business_id <> branch.business_id) LIMIT 20`],
  ['inventory_movements.reversal_of_movement_id', `SELECT movement.id FROM inventory_movements AS movement
    LEFT JOIN inventory_movements AS reversal ON reversal.id = movement.reversal_of_movement_id
    WHERE movement.reversal_of_movement_id IS NOT NULL
      AND (reversal.id IS NULL OR movement.business_id <> reversal.business_id) LIMIT 20`],
  ['payment_transactions.subscription_id', `SELECT payment.id FROM payment_transactions AS payment
    LEFT JOIN subscriptions AS subscription ON subscription.id = payment.subscription_id
    WHERE payment.subscription_id IS NOT NULL
      AND (subscription.id IS NULL OR payment.business_id <> subscription.business_id) LIMIT 20`],
  ['sessions.business_membership', `SELECT session_row.id FROM sessions AS session_row
    JOIN users AS app_user ON app_user.id = session_row.user_id
    LEFT JOIN business_members AS member
      ON member.business_id = session_row.business_id AND member.email = app_user.email
    WHERE member.id IS NULL LIMIT 20`],
  ['support_tickets.creator_membership', `SELECT ticket.id FROM support_tickets AS ticket
    JOIN users AS app_user ON app_user.id = ticket.created_by_user_id
    LEFT JOIN business_members AS member
      ON member.business_id = ticket.business_id AND member.email = app_user.email
    WHERE member.id IS NULL LIMIT 20`],
  ['support_ticket_events.actor_membership', `SELECT ticket_event.id FROM support_ticket_events AS ticket_event
    JOIN users AS app_user ON app_user.id = ticket_event.actor_user_id
    LEFT JOIN business_members AS member
      ON member.business_id = ticket_event.business_id AND member.email = app_user.email
    WHERE member.id IS NULL LIMIT 20`],
]

export async function assertTenantIntegrityPreflight(connection) {
  const conflicts = []
  for (const [relationship, sql] of tenantIntegrityPreflightQueries) {
    let rows
    try {
      rows = await readRows(connection, sql)
    } catch (error) {
      const code = safeMigrationErrorCode(error)
      throw new Error(`MariaDB tenant-integrity preflight failed for ${relationship} (${code})`)
    }
    if (rows.length) {
      const ids = rows.map((row) => String(row.id)).filter((id) => /^\d+$/.test(id))
      conflicts.push(`${relationship} row IDs: ${ids.join(', ')}`)
    }
  }
  if (conflicts.length) {
    throw new Error(
      `MariaDB migration 2 blocked; reconcile these existing rows before retrying (at most 20 IDs per check): ${conflicts.join('; ')}`
    )
  }
}

export async function assertTenantRelationshipPreflight(connection) {
  const conflicts = []
  for (const [relationship, sql] of tenantRelationshipPreflightQueries) {
    let rows
    try {
      rows = await readRows(connection, sql)
    } catch (error) {
      const code = safeMigrationErrorCode(error)
      throw new Error(`MariaDB tenant-relationship preflight failed for ${relationship} (${code})`)
    }
    if (rows.length) {
      const ids = rows.map((row) => String(row.id)).filter((id) => /^\d+$/.test(id))
      conflicts.push(`${relationship} row IDs: ${ids.join(', ')}`)
    }
  }
  if (conflicts.length) {
    throw new Error(
      `MariaDB migration 3 blocked; reconcile these existing rows before retrying (at most 20 IDs per check): ${conflicts.join('; ')}`
    )
  }
}

async function createMigrationTable(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INT UNSIGNED NOT NULL,
      name VARCHAR(128) NOT NULL,
      checksum CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      status VARCHAR(16) NOT NULL,
      started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      applied_at DATETIME(3) NULL,
      PRIMARY KEY (version),
      CONSTRAINT chk_schema_migrations_status CHECK (status IN ('applying', 'applied'))
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin
  `)
}

export async function runMariaDbMigrations(pool, {
  migrationsDir = defaultMigrationsDir,
  expectedMigrations,
  expectedTables,
  verifyTarget,
} = {}) {
  if (expectedMigrations !== undefined) {
    if (!Array.isArray(expectedMigrations) || expectedMigrations.some((migration) =>
      !Number.isInteger(migration?.version) || migration.version < 1
      || typeof migration.name !== 'string' || !migration.name
      || (migration.checksum !== undefined
        && (typeof migration.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(migration.checksum)))
    )) {
      throw new TypeError('Expected MariaDB migrations must contain positive versions, names, and valid optional checksums')
    }
  }
  if (verifyTarget !== undefined && typeof verifyTarget !== 'function') {
    throw new TypeError('MariaDB target verification must be a function')
  }
  if (expectedTables !== undefined && (!Array.isArray(expectedTables)
    || expectedTables.some((table) => typeof table !== 'string' || !/^[a-z_]+$/.test(table)))) {
    throw new TypeError('Expected MariaDB tables must be lowercase table names')
  }

  const migrations = await loadMigrations(migrationsDir)
  if (expectedMigrations) {
    const expected = [...expectedMigrations].sort((left, right) => left.version - right.version)
    const matches = expected.length === migrations.length
      && expected.every((migration, index) =>
        migration.version === migrations[index].version
        && migration.name === migrations[index].name
        && (migration.checksum === undefined || migration.checksum === migrations[index].checksum)
      )
    if (!matches) {
      throw new Error('MariaDB migration command requires exactly the approved migration versions and names')
    }
  }
  if (!migrations.length) return []

  const connection = await pool.getConnection()
  let lockAcquired = false
  const applied = []
  let migrationError

  try {
    const [lockRows] = await connection.query(
      'SELECT GET_LOCK(?, 10) AS acquired',
      [migrationLockName]
    )
    if (Number(lockRows?.[0]?.acquired) !== 1) {
      throw new Error('Could not acquire the MariaDB schema migration lock')
    }
    lockAcquired = true
    await assertMigrationTarget(connection, { requireProductionTarget: !verifyTarget })
    if (verifyTarget) await verifyTarget(connection)
    await connection.query("SET time_zone = '+00:00'")

    const existingTables = await readExistingTargetTables(connection)
    const hasMigrationTable = existingTables.has('schema_migrations')
    if (expectedTables) {
      const knownTables = new Set(['schema_migrations', ...expectedTables])
      const unexpectedTables = [...existingTables].filter((table) => !knownTables.has(table))
      if (unexpectedTables.length) {
        throw new Error(
          `MariaDB migration target contains unexpected tables: ${unexpectedTables.join(', ')}`
        )
      }
    }
    if (!hasMigrationTable && existingTables.size) {
      throw new Error(
        `MariaDB initial schema requires an empty target schema; existing tables found: ${[...existingTables].join(', ')}`
      )
    }

    await createMigrationTable(connection)
    const storedMigrations = await readRows(
      connection,
      'SELECT version, name, checksum, status FROM schema_migrations'
    )
    const storedByVersion = new Map(storedMigrations.map((migration) => [Number(migration.version), migration]))
    const availableVersions = new Set(migrations.map((migration) => migration.version))
    const missingFiles = storedMigrations.filter((migration) => !availableVersions.has(Number(migration.version)))
    if (missingFiles.length) {
      throw new Error(`MariaDB schema has migration versions without files: ${missingFiles.map((row) => row.version).join(', ')}`)
    }

    for (const migration of migrations) {
      const existing = storedByVersion.get(migration.version)
      if (existing && (existing.name !== migration.name
        || (existing.checksum !== migration.checksum && existing.checksum !== migration.legacyChecksum))) {
        throw new Error(`Applied MariaDB migration ${migration.version} has changed; add a new migration instead`)
      }
      if (existing?.status === 'applied') continue
      if (existing && existing.status !== 'applying') {
        throw new Error(`MariaDB migration ${migration.version} has an invalid recorded status`)
      }

      if (migration.version === 2 && migration.name === 'tenant_integrity') {
        await assertTenantIntegrityPreflight(connection)
      }
      if (migration.version === 3 && migration.name === 'tenant_relationships') {
        await assertTenantRelationshipPreflight(connection)
      }

      if (!existing && migration.version === 1) {
        const collisions = INITIAL_SCHEMA_TABLES.filter((table) => existingTables.has(table))
        if (collisions.length) {
          throw new Error(
            `MariaDB initial schema requires an empty target schema; existing tables found: ${collisions.join(', ')}`
          )
        }
      }

      if (!existing) {
        await connection.query(
          `INSERT INTO schema_migrations (version, name, checksum, status)
           VALUES (?, ?, ?, 'applying')`,
          [migration.version, migration.name, migration.checksum]
        )
      }

      for (const statement of migration.statements) {
        if (await assertForeignKeyStatementResumable(connection, statement)) continue
        await connection.query(statement)
      }

      const [updateResult] = await connection.query(
        `UPDATE schema_migrations
         SET status = 'applied', applied_at = CURRENT_TIMESTAMP(3)
         WHERE version = ? AND status = 'applying'`,
        [migration.version]
      )
      if (updateResult.affectedRows !== 1) {
        throw new Error(`MariaDB migration ${migration.version} did not record its applied state`)
      }
      applied.push(migration.version)
    }

  } catch (error) {
    migrationError = error
  }

  const cleanupErrors = []
  try {
    if (lockAcquired) {
      const [releaseRows] = await connection.query(
        'SELECT RELEASE_LOCK(?) AS released',
        [migrationLockName]
      )
      if (Number(releaseRows?.[0]?.released) !== 1) {
        throw new Error('Could not release the MariaDB schema migration lock')
      }
    }
  } catch (error) {
    cleanupErrors.push(error)
  }
  try {
    connection.release()
  } catch (error) {
    cleanupErrors.push(error)
  }

  if (migrationError && cleanupErrors.length) {
    throw new AggregateError([migrationError, ...cleanupErrors], 'MariaDB migration failed and cleanup was incomplete', {
      cause: migrationError,
    })
  }
  if (migrationError) throw migrationError
  if (cleanupErrors.length === 1) throw cleanupErrors[0]
  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, 'MariaDB migration cleanup was incomplete')
  }
  return applied
}
