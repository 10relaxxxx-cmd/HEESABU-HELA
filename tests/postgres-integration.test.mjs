import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL
const expectedTables = [
  'users', 'sessions', 'businesses', 'business_members', 'branches', 'plans',
  'subscriptions', 'payment_transactions', 'product_categories', 'suppliers',
  'products', 'branch_stock', 'inventory_movements', 'inventory_transfers',
  'customers', 'customer_payments', 'sales', 'sale_items', 'sale_payments',
  'purchases', 'purchase_items', 'expense_categories', 'expenses',
  'notifications', 'audit_logs',
]
let localTestDatabase = false
if (databaseUrl) {
  const hostname = new URL(databaseUrl).hostname
  localTestDatabase = ['localhost', '127.0.0.1', '::1'].includes(hostname)
}

test('Neon migration executes and enforces PostgreSQL constraints on a disposable database', {
  skip: !databaseUrl
    ? 'Set POSTGRES_TEST_DATABASE_URL to an explicitly disposable local PostgreSQL database'
    : localTestDatabase ? false : 'PostgreSQL integration tests only connect to a loopback test database',
}, async () => {
  const { Pool } = await import('pg')
  const pool = new Pool({ connectionString: databaseUrl, max: 1, connectionTimeoutMillis: 5000 })
  const client = await pool.connect()

  async function expectConstraintViolation(sql, values, expectedCode) {
    await client.query('SAVEPOINT expected_constraint')
    await assert.rejects(client.query(sql, values), (error) => error.code === expectedCode)
    await client.query('ROLLBACK TO SAVEPOINT expected_constraint')
    await client.query('RELEASE SAVEPOINT expected_constraint')
  }

  try {
    await client.query('BEGIN')
    const conflictingObjects = await client.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
      [[
        'users', 'sessions', 'businesses', 'business_members', 'branches', 'plans',
        'subscriptions', 'payment_transactions', 'product_categories', 'suppliers',
        'products', 'branch_stock', 'inventory_movements', 'inventory_transfers',
        'customers', 'customer_payments', 'sales', 'sale_items', 'sale_payments',
        'purchases', 'purchase_items', 'expense_categories', 'expenses',
        'notifications', 'audit_logs',
      ]]
    )
    assert.deepEqual(conflictingObjects.rows, [], 'test database public schema must be empty of application tables')
    const conflictingFunctions = await client.query(
      `SELECT to_regprocedure('public.business_operations_allowed(integer,timestamp with time zone)') AS entitlement,
              to_regprocedure('public.start_business_trial(integer,integer)') AS trial,
              to_regprocedure('public.allocate_sale_receipt(integer,timestamp with time zone)') AS receipt,
              to_regprocedure('public.transfer_inventory_now(integer,integer,integer,integer,numeric,text)') AS transfer,
              to_regprocedure('public.complete_subscription_payment(text,text,numeric,jsonb)') AS payment,
              to_regclass('public.sale_receipt_number_seq') AS receipt_sequence`
    )
    assert.deepEqual(
      conflictingFunctions.rows[0],
      { entitlement: null, trial: null, receipt: null, transfer: null, payment: null, receipt_sequence: null },
      'test database must not contain conflicting migration functions or sequence'
    )
    const schema = await fs.readFile(
      new URL('../server/postgres/migrations/001_initial_schema.sql', import.meta.url),
      'utf8'
    )
    await client.query(schema)

    const tableResult = await client.query(
      `SELECT count(*)::integer AS count FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = $2 AND table_name = ANY($3::text[])`,
      ['public', 'BASE TABLE', expectedTables]
    )
    assert.equal(tableResult.rows[0].count, 25)

    const plans = await client.query(
      'SELECT name, monthly_price_kes::integer AS price FROM plans ORDER BY sort_order'
    )
    assert.deepEqual(plans.rows, [
      { name: 'Mwananchi Starter', price: 280 },
      { name: 'Mwananchi Standard', price: 480 },
      { name: 'Mwananchi Business', price: 720 },
      { name: 'Mwananchi Premium', price: 1000 },
    ])

    const businesses = await client.query(
      'INSERT INTO businesses (name) VALUES ($1), ($2) RETURNING id',
      ['Tenant One', 'Tenant Two']
    )
    const [tenantOne, tenantTwo] = businesses.rows.map((row) => row.id)
    const branches = await client.query(
      'INSERT INTO branches (business_id, name) VALUES ($1, $2), ($1, $3) RETURNING id',
      [tenantOne, 'North', 'South']
    )
    const productOne = await client.query(
      'INSERT INTO products (business_id, name, sku) VALUES ($1, $2, $3) RETURNING id',
      [tenantOne, 'Product One', 'P-1']
    )
    const productTwo = await client.query(
      'INSERT INTO products (business_id, name, sku) VALUES ($1, $2, $3) RETURNING id',
      [tenantTwo, 'Product Two', 'P-2']
    )

    await expectConstraintViolation(
      'INSERT INTO branch_stock (business_id, branch_id, product_id) VALUES ($1, $2, $3)',
      [tenantOne, branches.rows[0].id, productTwo.rows[0].id],
      '23503'
    )
    await client.query(
      'INSERT INTO branch_stock (business_id, branch_id, product_id, quantity) VALUES ($1, $2, $3, 2)',
      [tenantOne, branches.rows[0].id, productOne.rows[0].id]
    )

    const sale = await client.query(
      `INSERT INTO sales (business_id, branch_id, receipt_number, total, amount_paid, outstanding_balance, payment_status)
       VALUES ($1, $2, $3, 100, 0, 100, 'unpaid') RETURNING id`,
      [tenantOne, branches.rows[0].id, 'RCP-TEST-1']
    )
    await client.query(
      'INSERT INTO sale_items (business_id, sale_id, product_id, product_name, quantity, unit_price, line_total) VALUES ($1, $2, $3, $4, 1, 100, 100)',
      [tenantOne, sale.rows[0].id, productOne.rows[0].id, 'Product One']
    )
    await expectConstraintViolation(
      `INSERT INTO sales (business_id, receipt_number) VALUES ($1, $2)`,
      [tenantOne, 'RCP-TEST-1'],
      '23505'
    )
    await client.query(
      'INSERT INTO sales (business_id, receipt_number) VALUES ($1, $2)',
      [tenantTwo, 'RCP-TEST-1']
    )

    const starterPlanId = (await client.query(
      "SELECT id FROM plans WHERE name = 'Mwananchi Starter'"
    )).rows[0].id
    const trial = await client.query(
      'SELECT public.start_business_trial($1, $2) AS id',
      [tenantOne, starterPlanId]
    )
    await expectConstraintViolation(
      `INSERT INTO subscriptions (business_id, plan_id, status) VALUES ($1, $2, 'trial')`,
      [tenantTwo, starterPlanId],
      '23514'
    )
    const trialInfo = await client.query(
      'SELECT trial_ends_at - created_at AS duration FROM subscriptions WHERE id = $1',
      [trial.rows[0].id]
    )
    assert.equal(trialInfo.rows[0].duration, '30 days')
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantOne])).rows[0].business_operations_allowed, true)
    await client.query(
      'UPDATE subscriptions SET trial_ends_at = now() - interval \'1 second\' WHERE business_id = $1',
      [tenantOne]
    )
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantOne])).rows[0].business_operations_allowed, false)

    await client.query(
      `INSERT INTO subscriptions (business_id, plan_id, status, current_period_end)
       VALUES ($1, $2, 'past_due', now() + interval '30 days')`,
      [tenantTwo, starterPlanId]
    )
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantTwo])).rows[0].business_operations_allowed, false)
    await client.query(
      "UPDATE subscriptions SET status = 'active' WHERE business_id = $1",
      [tenantTwo]
    )
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantTwo])).rows[0].business_operations_allowed, true)
    await client.query(
      'UPDATE subscriptions SET current_period_end = now() - interval \'1 second\' WHERE business_id = $1',
      [tenantTwo]
    )
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantTwo])).rows[0].business_operations_allowed, false)
    await client.query(
      "UPDATE subscriptions SET status = 'cancelled' WHERE business_id = $1",
      [tenantTwo]
    )
    assert.equal((await client.query('SELECT public.business_operations_allowed($1)', [tenantTwo])).rows[0].business_operations_allowed, false)

    await client.query(
      `INSERT INTO payment_transactions
        (business_id, subscription_id, plan_id, amount_kes, mpesa_checkout_request_id, idempotency_key)
       VALUES ($1, $2, $3, 280, 'checkout-1', 'idem-1')`,
      [tenantOne, trial.rows[0].id, starterPlanId]
    )
    const firstCompletion = await client.query(
      'SELECT public.complete_subscription_payment($1, $2, $3, $4::jsonb) AS completed',
      ['checkout-1', 'MPESA-RECEIPT-1', 280, JSON.stringify({ verified: true })]
    )
    assert.equal(firstCompletion.rows[0].completed, true)
    const firstPeriodEnd = (await client.query(
      'SELECT current_period_end FROM subscriptions WHERE id = $1',
      [trial.rows[0].id]
    )).rows[0].current_period_end
    const replayCompletion = await client.query(
      'SELECT public.complete_subscription_payment($1, $2, $3, $4::jsonb) AS completed',
      ['checkout-1', 'MPESA-RECEIPT-1', 280, JSON.stringify({ verified: true })]
    )
    assert.equal(replayCompletion.rows[0].completed, true)
    assert.equal((await client.query(
      'SELECT current_period_end FROM subscriptions WHERE id = $1',
      [trial.rows[0].id]
    )).rows[0].current_period_end.getTime(), firstPeriodEnd.getTime())

    await expectConstraintViolation(
      `INSERT INTO payment_transactions
        (business_id, subscription_id, plan_id, amount_kes, mpesa_checkout_request_id, idempotency_key)
       VALUES ($1, $2, $3, 280, 'checkout-2', 'idem-1')`,
      [tenantOne, trial.rows[0].id, starterPlanId],
      '23505'
    )
    await expectConstraintViolation(
      `INSERT INTO payment_transactions
        (business_id, subscription_id, plan_id, amount_kes, mpesa_checkout_request_id, idempotency_key)
       VALUES ($1, $2, $3, 280, 'checkout-1', 'idem-2')`,
      [tenantOne, trial.rows[0].id, starterPlanId],
      '23505'
    )
  } finally {
    try {
      await client.query('ROLLBACK')
    } finally {
      client.release()
      await pool.end()
    }
  }
})
