import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assertTenantIntegrityPreflight,
  assertTenantRelationshipPreflight,
  INITIAL_SCHEMA_TABLES,
  runMariaDbMigrations,
  splitSqlStatements,
} from '../server/mariadb/migrate.js'

const schemaUrl = new URL('../server/mariadb/migrations/001_initial_schema.sql', import.meta.url)

test('MariaDB initial schema and migrations match the final application table set', async () => {
  const sql = await fs.readFile(schemaUrl, 'utf8')
  const sqliteSource = await fs.readFile(new URL('../server/db.js', import.meta.url), 'utf8')
  const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/gi)]
    .map((match) => match[1])
  const sqliteTables = [...sqliteSource.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/gi)]
    .map((match) => match[1])
  const googleMigrationSql = await fs.readFile(
    new URL('../server/mariadb/migrations/007_google_oauth.sql', import.meta.url),
    'utf8'
  )
  const assistantMigrationSql = await fs.readFile(
    new URL('../server/mariadb/migrations/008_ai_assistant_operations.sql', import.meta.url),
    'utf8'
  )
  const migrationTables = [
    ...googleMigrationSql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_]+)/gi),
    ...assistantMigrationSql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+([a-z_]+)/gi),
  ]
    .map((match) => match[1])
  const finalMariaDbTables = [...tables, ...migrationTables]

  assert.equal(tables.length, 33)
  assert.equal(sqliteTables.length, 33)
  assert.deepEqual([...tables].sort(), [...sqliteTables].sort())
  assert.deepEqual([...finalMariaDbTables].sort(), [...INITIAL_SCHEMA_TABLES].sort())
  assert.equal(new Set(tables).size, tables.length)
  for (const migration of [
    'mpesa_merchant_request_id',
    'raw_callback',
    'idempotency_key',
    'previous_cost_price',
    'reversal_of_movement_id',
    'features',
  ]) {
    assert.match(sqliteSource, new RegExp(`ADD COLUMN ${migration}|${migration} TEXT`))
    assert.match(sql, new RegExp(`\\b${migration}\\b`))
  }
  assert.deepEqual([...tables].sort(), [
    'audit_logs', 'branch_stock', 'branches', 'business_members', 'businesses',
    'customer_credit_ledger_migrations', 'customer_opening_balances',
    'customer_payment_allocations', 'customer_payments', 'customers',
    'expense_categories', 'expenses', 'inventory_movements',
    'inventory_transfers', 'notifications', 'payment_integrity_migrations',
    'payment_transactions', 'plans', 'product_categories', 'products',
    'purchase_items', 'purchase_lifecycle_migrations', 'purchases',
    'sale_items', 'sale_payments', 'sales', 'sessions', 'subscriptions',
    'suppliers', 'support_ticket_events', 'support_ticket_migrations',
    'support_tickets', 'users',
  ])
  assert.match(assistantMigrationSql, /FOREIGN KEY \(business_id, user_id\)[\s\S]*REFERENCES business_members \(business_id, user_id\)/)
})

test('all MariaDB tables use InnoDB and utf8mb4 and every foreign key references a declared table', async () => {
  const sql = await fs.readFile(schemaUrl, 'utf8')
  const definitions = sql.split(/(?=CREATE TABLE IF NOT EXISTS\s+[a-z_]+)/i).filter((part) => part.trim())
  assert.equal(definitions.length, 33)
  for (const definition of definitions) {
    assert.match(definition, /ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;/)
  }

  const declared = new Set(INITIAL_SCHEMA_TABLES)
  const references = [...sql.matchAll(/FOREIGN KEY\s*\([^)]*\)\s*REFERENCES\s+([a-z_]+)/gi)]
    .map((match) => match[1])
  assert.ok(references.length >= 40)
  for (const table of references) assert.equal(declared.has(table), true, `undeclared FK target: ${table}`)
})

test('schema maps monetary and quantity values to decimals and preserves critical constraints', async () => {
  const sql = await fs.readFile(schemaUrl, 'utf8')
  for (const pattern of [
    /cost_price DECIMAL\(38,12\)/,
    /selling_price DECIMAL\(38,12\)/,
    /total_amount DECIMAL\(38,12\)/,
    /outstanding_balance DECIMAL\(38,12\)/,
    /amount DECIMAL\(38,12\)/,
    /tax_rate DECIMAL\(18,10\)/,
    /allow_negative_stock TINYINT\(1\)/,
    /created_at DATETIME\(3\)/,
    /expense_date DATE/,
  ]) {
    assert.match(sql, pattern)
  }

  for (const index of [
    'products_business_sku_uq',
    'sales_business_receipt_uq',
    'sales_idempotency_uq',
    'customer_payments_business_idempotency_uq',
    'customer_opening_balances_customer_uq',
    'customer_payment_allocations_payment_sale_uq',
    'customer_payment_allocations_payment_opening_uq',
    'support_ticket_events_idempotency_uq',
    'payment_transactions_checkout_request_uq',
    'payment_transactions_merchant_request_uq',
    'payment_transactions_mpesa_receipt_uq',
  ]) {
    assert.match(sql, new RegExp(`UNIQUE KEY ${index}\\b`))
  }
  for (const index of [
    'purchase_items_purchase_idx',
    'inventory_movements_purchase_reference_idx',
    'customer_payments_customer_created_idx',
    'customer_payment_allocations_customer_idx',
    'customer_payment_allocations_sale_idx',
    'support_tickets_business_created_idx',
    'support_ticket_events_history_idx',
  ]) {
    assert.match(sql, new RegExp(`\\n  KEY ${index}\\b`))
  }
  assert.match(sql, /GENERATED ALWAYS AS \(NULLIF\(TRIM\(mpesa_checkout_request_id\), ''\)\) VIRTUAL/)
  assert.match(sql, /FOREIGN KEY \(business_id, product_id\)\s+REFERENCES products \(business_id, id\)/)
  assert.match(sql, /FOREIGN KEY \(business_id, from_branch_id\)\s+REFERENCES branches \(business_id, id\)/)
  assert.match(sql, /FOREIGN KEY \(business_id, customer_id\)\s+REFERENCES customers \(business_id, id\)/)
  assert.match(sql, /FOREIGN KEY \(ticket_id, business_id\)\s+REFERENCES support_tickets \(id, business_id\)/)
  assert.match(sql, /customer_payments_customer_created_idx \(business_id, customer_id, created_at DESC\)/)
  assert.match(sql, /support_tickets_business_created_idx \(business_id, created_at DESC\)/)
  assert.match(sql, /previous_cost_price DECIMAL\(38,12\) NULL/)
  assert.match(sql, /reversal_of_movement_id BIGINT NULL/)
  assert.match(sql, /CHECK \(category IN \('general', 'billing', 'technical', 'account', 'other'\)\)/)
})

test('MariaDB tenant migration adds scoped relationships without changing nullable delete behavior', async () => {
  const sql = await fs.readFile(new URL('../server/mariadb/migrations/002_tenant_integrity.sql', import.meta.url), 'utf8')
  for (const constraint of [
    'fk_sales_branch_tenant',
    'fk_sales_customer_tenant',
    'fk_purchases_branch_tenant',
    'fk_purchases_supplier_tenant',
    'fk_sale_items_product_tenant',
    'fk_purchase_items_product_tenant',
    'fk_expenses_branch_tenant',
    'fk_expenses_category_tenant',
    'fk_branch_stock_branch_tenant',
    'fk_branch_stock_product_tenant',
  ]) {
    assert.match(sql, new RegExp(`ADD CONSTRAINT ${constraint}\\b`))
  }
  assert.match(sql, /REFERENCES branches \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES customers \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES suppliers \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES expense_categories \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES sales \(business_id, id\) ON DELETE CASCADE/)
  assert.match(sql, /REFERENCES purchases \(business_id, id\) ON DELETE CASCADE/)
  assert.match(sql, /REFERENCES products \(business_id, id\) ON DELETE RESTRICT/)
  assert.match(sql, /REFERENCES branches \(business_id, id\) ON DELETE CASCADE/)
  assert.match(sql, /REFERENCES products \(business_id, id\) ON DELETE CASCADE/)
  assert.match(sql, /ADD UNIQUE KEY IF NOT EXISTS expense_categories_business_id_uq/)
  assert.match(sql, /ADD COLUMN IF NOT EXISTS business_id BIGINT NULL/)
})

test('MariaDB tenant migration replaces trimming generated columns with exact validated identifiers', async () => {
  const sql = await fs.readFile(new URL('../server/mariadb/migrations/002_tenant_integrity.sql', import.meta.url), 'utf8')
  assert.match(sql, /DROP COLUMN IF EXISTS mpesa_checkout_request_id_normalized/)
  assert.match(sql, /DROP COLUMN IF EXISTS mpesa_merchant_request_id_normalized/)
  assert.match(sql, /DROP COLUMN IF EXISTS mpesa_receipt_number_normalized/)
  assert.match(sql, /ADD COLUMN IF NOT EXISTS mpesa_checkout_request_id_normalized VARCHAR\(512\) NULL/)
  assert.match(sql, /ADD UNIQUE KEY IF NOT EXISTS payment_transactions_checkout_request_uq/)
  assert.match(sql, /SET mpesa_checkout_request_id_normalized = mpesa_checkout_request_id/)
  assert.match(sql, /SET NEW\.mpesa_checkout_request_id_normalized = NEW\.mpesa_checkout_request_id/)
  assert.match(sql, /NEW\.mpesa_merchant_request_id_normalized = NEW\.mpesa_merchant_request_id/)
  assert.match(sql, /NEW\.mpesa_receipt_number_normalized = NEW\.mpesa_receipt_number/)
  const statements = splitSqlStatements(sql)
  const drop = statements.findIndex(s => s.includes('DROP COLUMN IF EXISTS mpesa_checkout_request_id_normalized'))
  const add = statements.findIndex(s => s.includes('ADD COLUMN IF NOT EXISTS mpesa_checkout_request_id_normalized'))
  const backfill = statements.findIndex(s => s.startsWith('UPDATE payment_transactions'))
  const dropInsert = statements.indexOf('DROP TRIGGER IF EXISTS trg_mig002_payment_identifiers_insert')
  const dropUpdate = statements.indexOf('DROP TRIGGER IF EXISTS trg_mig002_payment_identifiers_update')
  assert.ok(dropInsert >= 0 && dropUpdate >= 0 && dropInsert < drop && dropUpdate < drop)
  assert.ok(drop < add && add < backfill, 'DROP and ADD must be separate ordered ALTER statements')
  assert.doesNotMatch(sql, /GENERATED ALWAYS|TRIM\(/)
})

test('MariaDB tenant migration trigger statements remain intact for the migration runner', async () => {
  const sql = await fs.readFile(new URL('../server/mariadb/migrations/002_tenant_integrity.sql', import.meta.url), 'utf8')
  const statements = splitSqlStatements(sql)
  assert.equal(statements.filter((statement) => statement.startsWith('CREATE TRIGGER')).length, 14)
  assert.equal(statements.filter((statement) => statement.startsWith('DROP TRIGGER')).length, 14)
  assert.ok(statements.every((statement) => statement.trim().length > 0))
})

test('MariaDB migration 3 adds the remaining tenant relationships without rewriting prior migrations', async () => {
  const sql = await fs.readFile(new URL('../server/mariadb/migrations/003_tenant_relationships.sql', import.meta.url), 'utf8')
  for (const constraint of [
    'fk_products_category_tenant',
    'fk_products_supplier_tenant',
    'fk_inventory_movements_branch_tenant',
    'fk_inventory_movements_reversal_tenant',
    'fk_payment_transactions_subscription_tenant',
    'fk_sessions_business_membership',
    'fk_support_tickets_creator_membership',
    'fk_support_ticket_events_actor_membership',
  ]) {
    assert.match(sql, new RegExp(`ADD CONSTRAINT ${constraint}\\b`))
  }
  assert.match(sql, /REFERENCES product_categories \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES suppliers \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES inventory_movements \(business_id, id\) ON DELETE RESTRICT/)
  assert.match(sql, /REFERENCES subscriptions \(business_id, id\) ON DELETE SET NULL/)
  assert.match(sql, /REFERENCES business_members \(business_id, user_id\) ON DELETE CASCADE/)
  assert.match(sql, /REFERENCES business_members \(business_id, user_id\) ON DELETE RESTRICT/)
  assert.match(sql, /CREATE TRIGGER trg_mig003_users_member_insert/)
  assert.equal(splitSqlStatements(sql).filter((statement) => statement.startsWith('CREATE TRIGGER')).length, 9)
})

test('MariaDB migration 4 provisions the existing subscription plans idempotently', async () => {
  const sql = await fs.readFile(new URL('../server/mariadb/migrations/004_seed_subscription_plans.sql', import.meta.url), 'utf8')
  for (const [name, price] of [
    ['Mwananchi Starter', 280],
    ['Mwananchi Standard', 480],
    ['Mwananchi Business', 720],
    ['Mwananchi Premium', 1000],
  ]) {
    assert.match(sql, new RegExp(`\\('${name}', '[^']+', ${price},`))
  }
  assert.match(sql, /ON DUPLICATE KEY UPDATE id = id/)
})

test('MariaDB tenant preflight reports only conflicting row IDs', async () => {
  const queried = []
  const connection = {
    async query(sql) {
      queried.push(sql)
      if (sql.includes('SELECT sale.id FROM sales AS sale')) return [[{ id: 42 }], []]
      if (sql.includes('HAVING COUNT(*) > 1')) return [[{ id: 73 }, { id: 74 }], []]
      return [[], []]
    },
  }

  await assert.rejects(
    assertTenantIntegrityPreflight(connection),
    (error) => error.message.includes('sales.branch_id row IDs: 42')
      && !error.message.includes('business name')
      && !error.message.includes('phone')
  )
  assert.equal(queried.length, 15)
})

test('MariaDB migration 3 preflight reports row IDs without exposing tenant data', async () => {
  const queried = []
  const connection = {
    async query(sql) {
      queried.push(sql)
      if (sql.includes('SELECT product.id FROM products AS product')) return [[{ id: 144 }], []]
      return [[], []]
    },
  }

  await assert.rejects(
    assertTenantRelationshipPreflight(connection),
    (error) => error.message.includes('products.category_id row IDs: 144')
      && !error.message.includes('business name')
      && !error.message.includes('email')
  )
  assert.equal(queried.length, 8)
})

test('MariaDB tenant preflight blocks duplicate provider identifiers without exposing their values', async () => {
  const connection = {
    async query(sql) {
      if (sql.includes('duplicate_checkout_identifier')) return [[{ id: 73 }, { id: 74 }], []]
      if (sql.includes('HAVING COUNT(*) > 1')) return [[{ id: 73 }, { id: 74 }], []]
      return [[], []]
    },
  }

  await assert.rejects(
    assertTenantIntegrityPreflight(connection),
    (error) => error.message.includes('duplicate_checkout_identifier row IDs: 73, 74')
      && !error.message.includes('CheckoutRequestID')
  )
})

class FakeMariaDbPool {
  tables = new Set()
  migrations = new Map()
  foreignKeys = []
  statements = []
  released = false
  failAtStatement = null
  failOnSql = null
  preflightConflict = false
  tenantRelationshipConflict = false
  identity = { database_name: 'silverbo_helatrak', server_version: '10.11.20-MariaDB' }

  async getConnection() {
    return {
      query: async (sql, values = []) => {
        const statement = sql.trim()
        this.statements.push(statement)
        if (statement === this.failOnSql) throw new Error('injected disposable migration failure')

        if (statement.startsWith('SELECT GET_LOCK')) return [[{ acquired: 1 }], []]
        if (statement.startsWith('SELECT RELEASE_LOCK')) return [[{ released: 1 }], []]
        if (statement.startsWith('SELECT DATABASE() AS database_name')) {
          return [[this.identity], []]
        }
        if (statement.includes('FROM information_schema.KEY_COLUMN_USAGE')) {
          const [table, ...names] = values
          return [this.foreignKeys.filter((foreignKey) =>
            foreignKey.table === table && names.includes(foreignKey.constraint_name)
          ), []]
        }
        if (statement.startsWith('SET time_zone')) return [{ affectedRows: 0 }, []]
        if (statement.startsWith('SELECT sale.id FROM sales AS sale')) {
          return [[...(this.preflightConflict ? [{ id: 42 }] : [])], []]
        }
        if (statement.includes('FROM payment_transactions')) return [[], []]
        if (statement.includes('SELECT product.id FROM products AS product')) {
          return [[...(this.tenantRelationshipConflict ? [{ id: 144 }] : [])], []]
        }
        if (/^SELECT (sale|purchase|item|expense|stock|id|movement|session_row|ticket|ticket_event)\.id FROM /.test(statement)) return [[], []]
        if (/^SELECT table_name AS table_name\s+FROM information_schema\.tables/.test(statement)) {
          return [[...this.tables].map((table_name) => ({ table_name })), []]
        }
        if (statement.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
          this.tables.add('schema_migrations')
          return [{ affectedRows: 0 }, []]
        }
        if (statement.startsWith('SELECT version, name, checksum, status FROM schema_migrations')) {
          return [[...this.migrations.values()], []]
        }
        if (statement.startsWith('INSERT INTO schema_migrations')) {
          const [version, name, checksum] = values
          this.migrations.set(version, { version, name, checksum, status: 'applying' })
          return [{ affectedRows: 1 }, []]
        }
        if (statement.startsWith("UPDATE schema_migrations")) {
          const [version] = values
          const migration = this.migrations.get(version)
          if (!migration || migration.status !== 'applying') return [{ affectedRows: 0 }, []]
          migration.status = 'applied'
          return [{ affectedRows: 1 }, []]
        }
        if (statement.startsWith('CREATE TABLE IF NOT EXISTS')) {
          const createdSchemaTables = this.statements.filter(
            (item) => item.startsWith('CREATE TABLE IF NOT EXISTS') && !item.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')
          ).length
          if (this.failAtStatement === createdSchemaTables) {
            throw new Error('injected disposable migration failure')
          }
          const [, name] = statement.match(/^CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/i) ?? []
          if (!name) throw new Error('fake driver could not parse CREATE TABLE')
          this.tables.add(name)
          return [{ affectedRows: 0 }, []]
        }
        if (statement.startsWith('ALTER TABLE')) {
          const table = statement.match(/^\s*ALTER\s+TABLE\s+`?([a-z0-9_]+)`?/i)?.[1]
          const pattern = /ADD\s+CONSTRAINT\s+`?([a-z0-9_]+)`?\s+FOREIGN\s+KEY\s*\(([^)]*)\)\s+REFERENCES\s+`?([a-z0-9_]+)`?\s*\(([^)]*)\)(?:\s+ON\s+DELETE\s+(CASCADE|SET\s+NULL|RESTRICT|NO\s+ACTION))?/gi
          for (const match of statement.matchAll(pattern)) {
            const columns = (value) => value.split(',').map((column) => column.trim().replace(/`/g, ''))
            for (const [index, column] of columns(match[2]).entries()) {
              this.foreignKeys.push({
                table,
                constraint_name: match[1],
                column_name: column,
                referenced_table_name: match[3],
                referenced_column_name: columns(match[4])[index],
                ordinal_position: index + 1,
                delete_rule: (match[5] ?? 'RESTRICT').toUpperCase(),
              })
            }
          }
          return [{ affectedRows: 0 }, []]
        }
        throw new Error(`Unexpected fake MariaDB query: ${statement}`)
      },
      release: () => { this.released = true },
    }
  }
}

async function createMigrationDirectory(t, sql = 'CREATE TABLE IF NOT EXISTS example_rows (id BIGINT PRIMARY KEY);') {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hh-mariadb-migrations-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  await fs.writeFile(path.join(directory, '001_initial.sql'), sql)
  return directory
}

test('MariaDB migration runner records versions and checks immutable migration checksums', async (t) => {
  const directory = await createMigrationDirectory(
    t,
    "CREATE TABLE IF NOT EXISTS example_rows (id BIGINT PRIMARY KEY); CREATE TABLE IF NOT EXISTS example_text (value VARCHAR(20) DEFAULT 'a;b');"
  )
  const pool = new FakeMariaDbPool()
  assert.deepEqual(await runMariaDbMigrations(pool, { migrationsDir: directory }), [1])
  assert.equal(pool.migrations.get(1).status, 'applied')
  assert.equal(pool.tables.has('example_rows'), true)
  assert.equal(pool.tables.has('example_text'), true)
  assert.equal(pool.released, true)

  const statementsBeforeRepeat = pool.statements.length
  assert.deepEqual(await runMariaDbMigrations(pool, { migrationsDir: directory }), [])
  assert.equal(pool.statements.length, statementsBeforeRepeat + 7)

  await fs.writeFile(path.join(directory, '001_initial.sql'), 'CREATE TABLE IF NOT EXISTS changed_rows (id BIGINT PRIMARY KEY);')
  await assert.rejects(runMariaDbMigrations(pool, { migrationsDir: directory }), /has changed/)
})

test('MariaDB migration refuses pre-existing application tables before changing schema', async (t) => {
  const directory = await createMigrationDirectory(t)
  const pool = new FakeMariaDbPool()
  pool.tables.add('businesses')

  await assert.rejects(
    runMariaDbMigrations(pool, {
      migrationsDir: directory,
      expectedTables: INITIAL_SCHEMA_TABLES,
    }),
    /requires an empty target schema; existing tables found: businesses/
  )
  assert.equal(pool.tables.has('schema_migrations'), false)
  assert.equal(pool.tables.has('example_rows'), false)
  assert.equal(pool.released, true)
})

test('MariaDB initial migration refuses unrelated existing tables in a fresh schema', async (t) => {
  const directory = await createMigrationDirectory(t)
  const pool = new FakeMariaDbPool()
  pool.tables.add('unrelated_table')

  await assert.rejects(
    runMariaDbMigrations(pool, { migrationsDir: directory }),
    /requires an empty target schema; existing tables found: unrelated_table/
  )
  assert.equal(pool.tables.has('schema_migrations'), false)
  assert.equal(pool.tables.has('example_rows'), false)
  assert.equal(pool.released, true)
})

test('MariaDB migration rejects unrelated tables even when its history table already exists', async (t) => {
  const directory = await createMigrationDirectory(t)
  const pool = new FakeMariaDbPool()
  pool.tables.add('schema_migrations')
  pool.tables.add('unrelated_table')

  await assert.rejects(
    runMariaDbMigrations(pool, {
      migrationsDir: directory,
      expectedTables: INITIAL_SCHEMA_TABLES,
    }),
    /contains unexpected tables: unrelated_table/
  )
  assert.equal(pool.statements.some((statement) =>
    statement.startsWith('CREATE TABLE IF NOT EXISTS example_rows')), false)
  assert.equal(pool.statements.some((statement) =>
    statement.startsWith('INSERT INTO schema_migrations')), false)
  assert.equal(pool.released, true)
})

test('MariaDB runner verifies the target before schema changes and pins the migration set', async (t) => {
  const directory = await createMigrationDirectory(t)
  const pool = new FakeMariaDbPool()
  const verification = async (connection) => {
    const [identity] = await connection.query(
      'SELECT DATABASE() AS database_name, VERSION() AS server_version'
    )
    assert.equal(identity[0].database_name, 'silverbo_helatrak')
  }

  assert.deepEqual(
    await runMariaDbMigrations(pool, {
      migrationsDir: directory,
      expectedMigrations: [{ version: 1, name: 'initial' }],
      verifyTarget: verification,
    }),
    [1]
  )
  assert.ok(pool.statements.indexOf('SELECT DATABASE() AS database_name, VERSION() AS server_version')
    < pool.statements.findIndex((statement) => statement.startsWith('CREATE TABLE IF NOT EXISTS example_rows')))

  await fs.writeFile(
    path.join(directory, '002_tenant_integrity.sql'),
    'ALTER TABLE example_rows ADD COLUMN tenant_id BIGINT NULL;'
  )
  const untouchedPool = new FakeMariaDbPool()
  await assert.rejects(
    runMariaDbMigrations(untouchedPool, {
      migrationsDir: directory,
      expectedMigrations: [{ version: 1, name: 'initial' }],
    }),
    /requires exactly the approved migration versions and names/
  )
  assert.equal(untouchedPool.statements.length, 0)

  const rejectedPool = new FakeMariaDbPool()
  await assert.rejects(
    runMariaDbMigrations(rejectedPool, {
      migrationsDir: directory,
      expectedMigrations: [
        { version: 1, name: 'initial' },
        { version: 2, name: 'tenant_integrity' },
      ],
      verifyTarget: async (connection) => {
        await connection.query('SELECT DATABASE() AS database_name, VERSION() AS server_version')
        throw new Error('target identity mismatch')
      },
    }),
    /target identity mismatch/
  )
  assert.equal(rejectedPool.statements.some((statement) =>
    statement.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')), false)
  assert.equal(rejectedPool.statements.some((statement) =>
    statement.startsWith('INSERT INTO schema_migrations')), false)
  assert.equal(rejectedPool.released, true)
})

test('MariaDB runner rejects a migration checksum mismatch before acquiring a connection', async (t) => {
  const directory = await createMigrationDirectory(t)
  const pool = new FakeMariaDbPool()
  await assert.rejects(
    runMariaDbMigrations(pool, {
      migrationsDir: directory,
      expectedMigrations: [{ version: 1, name: 'initial', checksum: '0'.repeat(64) }],
    }),
    /requires exactly the approved migration versions and names/
  )
  assert.equal(pool.statements.length, 0)
  assert.equal(pool.released, false)
})

test('MariaDB migration runner refuses the portfolio and unexpected database identities before DDL', async (t) => {
  const directory = await createMigrationDirectory(t)
  for (const database_name of ['silverbo_vickadmin', 'silverbo_hesabuhela', 'unexpected_database']) {
    const pool = new FakeMariaDbPool()
    pool.identity = { database_name, server_version: '10.11.20-MariaDB' }
    await assert.rejects(
      runMariaDbMigrations(pool, { migrationsDir: directory }),
      /forbidden|approved production database/
    )
    assert.equal(pool.statements.some((statement) =>
      statement.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')), false)
    assert.equal(pool.released, true)
  }
})

test('MariaDB initial migration resumes safely after partial DDL execution', async (t) => {
  const directory = await createMigrationDirectory(
    t,
    'CREATE TABLE IF NOT EXISTS first_rows (id BIGINT PRIMARY KEY); CREATE TABLE IF NOT EXISTS second_rows (id BIGINT PRIMARY KEY);'
  )
  const pool = new FakeMariaDbPool()
  pool.failAtStatement = 2
  await assert.rejects(runMariaDbMigrations(pool, { migrationsDir: directory }), /injected disposable migration failure/)
  assert.equal(pool.migrations.get(1).status, 'applying')
  assert.equal(pool.tables.has('first_rows'), true)
  assert.equal(pool.tables.has('second_rows'), false)

  pool.failAtStatement = null
  assert.deepEqual(await runMariaDbMigrations(pool, { migrationsDir: directory }), [1])
  assert.equal(pool.migrations.get(1).status, 'applied')
  assert.equal(pool.tables.has('first_rows'), true)
  assert.equal(pool.tables.has('second_rows'), true)
})

test('MariaDB migration safely resumes a matching foreign key after later DDL fails', async (t) => {
  const directory = await createMigrationDirectory(
    t,
    `CREATE TABLE IF NOT EXISTS tenants (id BIGINT PRIMARY KEY);
     CREATE TABLE IF NOT EXISTS example_rows (id BIGINT PRIMARY KEY);
     ALTER TABLE example_rows ADD CONSTRAINT fk_example_tenant
       FOREIGN KEY (tenant_id) REFERENCES tenants (id) ON DELETE CASCADE;
     CREATE TABLE IF NOT EXISTS final_rows (id BIGINT PRIMARY KEY);`
  )
  const pool = new FakeMariaDbPool()
  pool.failOnSql = 'CREATE TABLE IF NOT EXISTS final_rows (id BIGINT PRIMARY KEY)'
  await assert.rejects(runMariaDbMigrations(pool, { migrationsDir: directory }), /injected disposable migration failure/)
  assert.equal(pool.migrations.get(1).status, 'applying')
  assert.equal(pool.foreignKeys.some((key) => key.constraint_name === 'fk_example_tenant'), true)

  pool.failOnSql = null
  assert.deepEqual(await runMariaDbMigrations(pool, { migrationsDir: directory }), [1])
  assert.equal(pool.migrations.get(1).status, 'applied')
  assert.equal(pool.tables.has('final_rows'), true)
  assert.equal(
    pool.statements.filter((statement) => statement.startsWith('ALTER TABLE example_rows')).length,
    1
  )
})

test('MariaDB migration 2 blocks before recording or applying DDL when preflight finds conflicts', async (t) => {
  const directory = await createMigrationDirectory(t)
  await fs.writeFile(
    path.join(directory, '002_tenant_integrity.sql'),
    'ALTER TABLE example_rows ADD COLUMN tenant_id BIGINT NULL;'
  )
  const pool = new FakeMariaDbPool()
  pool.preflightConflict = true

  await assert.rejects(
    runMariaDbMigrations(pool, { migrationsDir: directory }),
    /migration 2 blocked; reconcile these existing rows/
  )
  assert.equal(pool.migrations.get(1).status, 'applied')
  assert.equal(pool.migrations.has(2), false)
  assert.equal(pool.statements.some((statement) => statement.startsWith('ALTER TABLE example_rows')), false)
  assert.equal(pool.released, true)
})

test('MariaDB migration 3 preflight blocks before recording or applying its DDL', async (t) => {
  const directory = await createMigrationDirectory(
    t,
    'CREATE TABLE IF NOT EXISTS first_rows (id BIGINT PRIMARY KEY);'
  )
  await fs.writeFile(
    path.join(directory, '002_tenant_integrity.sql'),
    'CREATE TABLE IF NOT EXISTS second_rows (id BIGINT PRIMARY KEY);'
  )
  await fs.writeFile(
    path.join(directory, '003_tenant_relationships.sql'),
    'CREATE TABLE IF NOT EXISTS tenant_relationship_rows (id BIGINT PRIMARY KEY);'
  )
  const pool = new FakeMariaDbPool()
  pool.tenantRelationshipConflict = true

  await assert.rejects(
    runMariaDbMigrations(pool, { migrationsDir: directory }),
    /migration 3 blocked; reconcile these existing rows before retrying .*products.category_id row IDs: 144/
  )
  assert.equal(pool.migrations.get(1).status, 'applied')
  assert.equal(pool.migrations.get(2).status, 'applied')
  assert.equal(pool.migrations.has(3), false)
  assert.equal(pool.tables.has('tenant_relationship_rows'), false)
  assert.equal(pool.released, true)
})
