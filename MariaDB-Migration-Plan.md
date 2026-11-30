# HESABU HELA — MariaDB Migration Plan (Phase B1)

## Status and scope

This is a preparation document, not a cutover plan. SQLite through
`better-sqlite3` remains the only active application database and Express
remains the active authentication provider. `DB_PROVIDER=sqlite` is the
required active setting. The application rejects `DB_PROVIDER=mariadb`; the
MariaDB pool in `server/mariadb/` is an explicit, unused foundation and is not
imported by server startup.

Phase B1 does not create a MariaDB schema, connect to HostPinnacle, migrate
records, replace SQLite queries, or change API behavior. The user-provided
HostPinnacle target (MariaDB 10.11.19, InnoDB, `localhost:3306`) has not been
independently verified. `mysql2` is intentionally a development dependency in
this phase; move it to runtime dependencies only in an approved phase that
actually activates a MariaDB adapter.

## Current database and authentication architecture

- `server/db.js` opens `data/hesabuhela.db` (or the explicit test-only
  `DB_PATH`), enables SQLite WAL and foreign keys, creates the schema, and
  applies startup migrations.
- `server/index.js` and `server/seed.js` execute SQLite-specific SQL directly.
  The API uses synchronous `better-sqlite3` statements and transaction
  callbacks; core financial and inventory writes are currently server-side
  transactions.
- Authentication is Express-managed and SQLite-backed. Password hashes and
  hashed bearer-session tokens are persisted by the application; there is no
  MariaDB or PostgreSQL authentication path.
- Direct database coupling is not confined to `server/db.js`: the source has
  database calls in `server/index.js` and `server/seed.js`, as well as schema,
  migration, and test code. Every query and transaction call site must be
  inventoried during a later refactor.
- `server/postgres/` is a separate, explicit PostgreSQL/Neon preparation
  foundation. Its current schema describes 25 application tables and is not
  parity with the active SQLite schema. It is not a MariaDB schema or a
  reusable dialect adapter.
- `.gitignore` already ignores `.env*` while explicitly allowing `.env.example`.
  The example includes no password; never commit a local `.env`.

The MariaDB pool configuration validates `MYSQL_HOST`, `MYSQL_DATABASE`,
`MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_PORT`, and `MYSQL_SSL`. Pool construction
is explicit and lazy; it does not itself open a network connection. Its
provisional pool size is five connections and must be checked against the
hosting plan's connection limits before activation. TLS validation is enabled
when `MYSQL_SSL=true`. `DECIMAL` results remain strings and large integers are
not coerced to JavaScript numbers by the driver.

## Proposed adapter boundary

Do not translate SQLite SQL mechanically or expose a synchronous compatibility
wrapper around MariaDB. A later refactor should introduce an asynchronous
repository/service boundary with explicit operations and an async transaction
context, for example:

- `database.withTransaction(async (tx) => ...)`, implemented with a dedicated
  pooled connection, `beginTransaction`, `commit`, rollback-on-error, and
  `release` in `finally`.
- Repository methods accept validated business identifiers and return typed
  domain records; HTTP handlers should not contain dialect-specific SQL.
- Keep SQLite as the default adapter until the MariaDB implementation has
  complete parity. Provider selection must fail closed; never silently fall
  back to a different database after connection or query failure.
- Preserve server-derived business identity and include `business_id` in
  tenant-scoped reads and writes. Add composite tenant foreign keys where the
  schema can support them, but retain Express authorization as a separate
  required control.
- For concurrent financial/inventory workflows, lock the relevant rows with
  InnoDB `SELECT ... FOR UPDATE` inside the same transaction. Do not rely on
  SQLite's database-wide write serialization or on process-local locks.
- Keep database-backed sessions and their revocation/expiry behavior. Refactor
  authentication to await repository calls before changing the active auth
  provider.
- Use a MariaDB-specific, ordered migration runner with checksums and a
  `schema_migrations` table. MariaDB DDL may auto-commit; migrations must be
  restartable and staged, with preflight checks and backups rather than relying
  on one transaction to undo all DDL.
- Translate known constraint errors into stable application errors without
  returning SQL, credentials, or raw database messages to clients. Log only
  sanitized metadata.
- Keep connection pooling and shutdown in one owner. On graceful shutdown,
  stop accepting requests, drain in-flight work, and await pool closure.

The active API currently relies on synchronous `lastInsertRowid`,
`last_insert_rowid()`, SQLite `ON CONFLICT`, and synchronous transaction
callbacks. These must be deliberately replaced, not emulated. MySQL insert
results provide `insertId`; it must be handled without unsafe integer
coercion. Receipt-number generation based on `COUNT(*) + 1` also needs a
concurrency-safe allocator before multiple writers use InnoDB.

## SQLite-to-MariaDB table-by-table compatibility

There are 33 tables in the active SQLite schema: 29 application tables and
four migration-marker tables. The mapping below reflects the current
`server/db.js` schema, not the separate PostgreSQL schema. Exact varchar
lengths, decimal scales, collations, and any strengthening of constraints
require data profiling and explicit review before DDL is written.

Common mapping: SQLite `INTEGER PRIMARY KEY AUTOINCREMENT` becomes a
MariaDB/InnoDB auto-incrementing integer, with the same signedness and width
used by every referencing foreign key. SQLite `TEXT` becomes an intentional
`VARCHAR(n)` for bounded/indexed identifiers or `TEXT` for unbounded content.
SQLite `INTEGER` flags become `BOOLEAN`/`TINYINT` with explicit 0/1 handling.
SQLite timestamps and dates stored as `TEXT` become normalized UTC
`DATETIME(3)` (or `DATE` for date-only values), after format and timezone
profiling. `REAL` columns must not be copied blindly into floating-point
columns.

| # | SQLite table | Current relationships, constraints, and compatibility work |
|---:|---|---|
| 1 | `businesses` | No foreign keys. `allow_negative_stock` is an integer boolean. `created_at`/`updated_at` are UTC-like SQLite datetime text. Map flags to checked booleans and timestamps to UTC `DATETIME(3)`; preserve currency, timezone, tax, and receipt text. |
| 2 | `business_members` | `business_id` references `businesses` with cascade; unique `(business_id, email)`. Preserve the composite unique key and cascade. Keep email indexable under `utf8mb4` using a deliberate length/collation. |
| 3 | `branches` | `business_id` references `businesses` with cascade. `is_default` and `is_active` are integer booleans. Convert flags and created/updated timestamp text; consider a business-scoped index for common lookups. |
| 4 | `plans` | Unique `name`; no foreign keys. `monthly_price_kes`, limits, storage, and sort order are integers; `features` is serialized text. Preserve integer currency semantics pending product confirmation and define a versioned encoding for `features` if it is JSON. |
| 5 | `subscriptions` | Unique `business_id` references `businesses` with cascade; `plan_id` references `plans`. Trial and period fields are nullable timestamp text. Preserve one-subscription-per-business uniqueness and validate/normalize UTC timestamps before import. |
| 6 | `payment_transactions` | `business_id` cascades to `businesses`; nullable `subscription_id` and `plan_id` use `SET NULL`; `idempotency_key` is unique. Three M-Pesa identifiers have SQLite partial unique indexes that ignore null/blank values. MariaDB permits multiple `NULL`s but not multiple empty strings, so normalize blank identifiers to `NULL` or use generated normalized keys before unique indexes. `amount_kes` is integer; `raw_callback` is unbounded text and must remain access-controlled. |
| 7 | `product_categories` | `business_id` cascades to `businesses`; unique `(business_id, name)`. Preserve uniqueness and size/collation the indexed name appropriately. |
| 8 | `suppliers` | `business_id` cascades to `businesses`; no declared unique key beyond the primary key. Preserve contact and notes text; add query indexes only from workload evidence. |
| 9 | `products` | `business_id` cascades; `category_id` and `supplier_id` use `SET NULL`; unique `(business_id, sku)`. `cost_price`/`selling_price` are `REAL` money, `stock_quantity`/`min_stock_level` are `REAL` quantities, `tax_rate` is `REAL`, and `is_active` is an integer flag. Require separate money, quantity, and rate precision decisions; retain tenant-scoped SKU uniqueness. Existing FKs do not prove that category/supplier belong to the same business. |
| 10 | `inventory_movements` | `business_id` cascades; nullable branch uses `SET NULL`; product uses `RESTRICT`; reversal self-reference uses `RESTRICT`. Quantity and previous/new balances are `REAL`. Preserve the self-reference and audit history; use a fixed decimal quantity scale selected from actual units. Existing independent FKs do not guarantee same-business branch/product ownership. |
| 11 | `purchases` | Business cascades; nullable branch/supplier use `SET NULL`. `total_amount` and `amount_paid` are `REAL`; `received_date` is nullable text; status fields are text. Map money to exact decimal/minor units after approval and normalize dates. |
| 12 | `purchase_items` | Purchase cascades; product uses `RESTRICT`. Quantity, cost, previous cost, and line total include `REAL` fields. Distinguish quantity scale from monetary scale; preserve `previous_cost_price` as nullable history. |
| 13 | `purchase_lifecycle_migrations` | Version is an integer primary key and `applied_at` is timestamp text; no auto-increment or foreign key. Map version to a non-auto-increment integer PK and timestamp to UTC. |
| 14 | `customers` | Business cascades. Credit limit, outstanding balance, and total purchases are `REAL` money; last purchase and audit fields are nullable/required timestamp text. Use exact money mapping and reconcile aggregates after import. |
| 15 | `customer_payments` | Business and customer cascade. Amount is `REAL`; `idempotency_key` is nullable and protected by a partial unique index on `(business_id, idempotency_key)`. MariaDB's nullable unique-key behavior can preserve multiple `NULL`s; verify empty strings are normalized and retain the business/customer/time lookup index. |
| 16 | `sales` | Business cascades; nullable branch/customer use `SET NULL`; unique `(business_id, receipt_number)` and globally unique nullable `idempotency_key`. Subtotal, discount, tax, total, paid, and outstanding fields are `REAL`; sale/created dates are text. Preserve uniqueness and credit states; migrate all money with no silent rounding. |
| 17 | `sale_items` | Sale cascades; product uses `RESTRICT`. Quantity is `REAL`; unit/cost price, discount, tax, and line total are `REAL`. Preserve product-name snapshot and use separate quantity and monetary types. |
| 18 | `sale_payments` | Sale cascades. Amount is `REAL`; method/reference and created time are text. Preserve payment history; exact money conversion and UTC timestamp validation are required. |
| 19 | `customer_opening_balances` | Business cascades; customer uses `RESTRICT`; unique `(business_id, customer_id)`. Original and remaining balances are `REAL` with non-negative checks. Keep checks and exact balances; confirm check enforcement and migration behavior on MariaDB 10.11. |
| 20 | `customer_payment_allocations` | Business cascades; customer, payment, optional sale, and optional opening balance use `RESTRICT`. Amount is `REAL` and positive; a check requires exactly one of `sale_id`/`opening_balance_id`. Two partial unique indexes prevent duplicate payment-to-sale and payment-to-opening allocations. Use nullable unique composites (MariaDB permits multiple `NULL`s) or equivalent explicit constraints; preserve the exactly-one-target check and verify historical rows first. |
| 21 | `customer_credit_ledger_migrations` | Version integer primary key and timestamp text; no auto-increment or FK. Map as a small version key plus UTC timestamp. |
| 22 | `expense_categories` | Business cascades; unique `(business_id, name)`. Preserve business-scoped uniqueness and indexed name length/collation. |
| 23 | `expenses` | Business cascades; nullable branch/category use `SET NULL`. Amount is `REAL`; expense date is date-only text, created time is datetime text. Map amount exactly, date to `DATE`, and creation time to UTC. |
| 24 | `notifications` | Business cascades; `is_read` is an integer boolean; created time is text. Convert flag and timestamp; retain message as nullable long text. |
| 25 | `audit_logs` | Nullable business reference cascades on delete; entity ID is an integer without an FK; details is text. Preserve nullable ownership and history policy; confirm whether cascading audit deletion is intended before any change. |
| 26 | `users` | Unique email; no foreign key. Password hash is text and must never be logged. Preserve unique email and choose a bounded/case-normalized email representation only after duplicate/collation analysis. |
| 27 | `sessions` | Unique `token_hash`; user and business both cascade; expiry and creation fields are text. Preserve token-hash-only storage, revocation semantics, and expiry checks; use UTC timestamps and index expiry/ownership after query review. |
| 28 | `branch_stock` | Unique `(branch_id, product_id)`; branch and product cascade. Quantity is an integer and updated time is text. Preserve uniqueness and integer semantics unless a reviewed business decision expands fractional stock; current schema lacks an explicit `business_id` FK. |
| 29 | `inventory_transfers` | Business/product/from-branch/to-branch FKs; quantity is integer; created time is text. Preserve transfer history and both branch references; add same-business constraints only with a reviewed schema/data migration. |
| 30 | `support_ticket_migrations` | Version integer primary key and timestamp text; no auto-increment or FK. Map like other migration markers. |
| 31 | `support_tickets` | Unique ticket reference; business and creator use `RESTRICT`; unique `(business_id, created_by_user_id, idempotency_key)` and `(id, business_id)`. Category, priority, status, and notification state have `CHECK` constraints. Preserve enum/check domains, idempotency, and the composite parent key used by ticket events. |
| 32 | `support_ticket_events` | Composite `(ticket_id, business_id)` FK references tickets with `RESTRICT`; business and actor use `RESTRICT`. Event and notification fields have checks. Partial unique `(ticket_id, actor_user_id, idempotency_key)` applies only to non-null keys; MariaDB nullable unique-key behavior can represent this if blank strings are normalized. Preserve event history and parent-business association. |
| 33 | `payment_integrity_migrations` | Version integer primary key and timestamp text; no auto-increment or FK. Map as a migration marker. Its existence/version controls payment-identifier unique indexes and must be migrated consistently with those indexes. |

### Index and constraint notes

The current named secondary indexes are:

- `purchase_items_purchase_idx` on `purchase_items(purchase_id)`.
- `inventory_movements_purchase_reference_idx` on
  `inventory_movements(business_id, reference_type, reference_id)`.
- `customer_payments_business_idempotency_uq` on
  `customer_payments(business_id, idempotency_key)` where the key is not null.
- `customer_payments_customer_created_idx` on
  `customer_payments(business_id, customer_id, created_at DESC)`.
- `customer_opening_balances_customer_uq` on
  `customer_opening_balances(business_id, customer_id)`.
- `customer_payment_allocations_payment_sale_uq` on
  `customer_payment_allocations(customer_payment_id, sale_id)` where
  `sale_id` is not null; `customer_payment_allocations_payment_opening_uq`
  similarly covers `(customer_payment_id, opening_balance_id)` when the
  opening-balance ID is not null.
- `customer_payment_allocations_customer_idx` on
  `customer_payment_allocations(business_id, customer_id, customer_payment_id)`.
- `customer_payment_allocations_sale_idx` on
  `customer_payment_allocations(business_id, sale_id)`.
- `support_tickets_business_created_idx` on
  `support_tickets(business_id, created_at DESC)`.
- `support_ticket_events_history_idx` on
  `support_ticket_events(business_id, ticket_id, created_at, id)`.
- `support_ticket_events_idempotency_uq` on
  `support_ticket_events(ticket_id, actor_user_id, idempotency_key)` where the
  idempotency key is not null.
- `payment_transactions_checkout_request_uq`,
  `payment_transactions_merchant_request_uq`, and
  `payment_transactions_mpesa_receipt_uq` each uniquely index their respective
  provider identifier only when it is non-null and non-blank.

Reproduce these intentionally, checking the actual SQLite schema and data
before adding MariaDB indexes. SQLite partial indexes are not directly
portable; nullable unique constraints or generated normalized columns must
preserve their exact null/blank semantics.

SQLite enforces foreign keys because `server/db.js` enables
`PRAGMA foreign_keys=ON`. Use InnoDB and verify all FK columns have exactly
matching types, signedness, charset/collation where relevant, and referenced
indexes. A future tenant-safe schema should add composite business ownership
references where appropriate, after checking and reconciling existing data;
do not assume current foreign keys alone prevent cross-business references.

## SQL and runtime changes required later

- `?` prepared-statement parameters can remain positional in mysql2, but query
  result shapes and `run/get/all` APIs differ. Replace every call site with
  explicit async repository methods.
- Replace `lastInsertRowid` and `last_insert_rowid()` with the connection-bound
  insert result's `insertId`; avoid unsafe `Number` conversion for large IDs.
- Rewrite SQLite `INSERT OR IGNORE` and `ON CONFLICT ... excluded` deliberately
  as MariaDB insert/upsert behavior. Do not use blanket `INSERT IGNORE` where
  it would conceal errors.
- Replace `datetime('now')`, `date('now')`, `julianday`, and SQLite date
  comparisons with UTC-aware MariaDB date/time operations or application
  timestamps, and test timezone/expiry boundary behavior.
- Replace `PRAGMA`/`sqlite_master` schema inspection with migration metadata
  and `information_schema`; map SQLite `ALTER TABLE` startup changes to
  versioned MariaDB migrations.
- Rewrite SQLite-specific partial indexes and conflict handling. Do not assume
  identical null, collation, check-constraint, or upsert semantics.
- Keep all financial and inventory writes on one transaction-bound connection.
  Use row locks for stock, customer credit, purchases, payment activation, and
  receipt allocation, and test concurrent requests with separate connections.

## Financial precision and conversion policy

The active SQLite schema stores many monetary values as `REAL`, and active
business logic uses JavaScript numbers. MariaDB `DECIMAL` storage alone does
not remove binary floating-point errors if the application still calculates
with `Number`.

Before any conversion:

1. Profile each financial and quantity column using a read-only copy of the
   database. Report nulls, signs, maximum values, fractional scales, and
   aggregate totals per business; do not modify the source.
2. Obtain approval for the currency's supported fractional unit and quantity
   precision. `DECIMAL(precision, scale)` cannot be selected from a schema
   declaration alone. Subscription and Daraja KES values currently use integer
   columns, while POS, credit, purchase, and expense values use `REAL`.
3. Use integer minor units if all supported monetary amounts are constrained
   to a fixed minor unit, or use a decimal arithmetic library with decimal
   strings end-to-end. Do not convert database decimals to JavaScript `Number`
   for arithmetic.
4. Define one documented rounding rule at the business-operation boundary.
   Never round silently while exporting/importing or in a DB adapter.
5. Reconcile source and target row counts, per-business totals, payment
   allocations, balances, stock ledgers, and historical receipt/payment
   references. Require signed-off differences before cutover.

Candidate conversions to assess (not approved schema declarations):

- Prices, sales totals, discounts, tax amounts, repayments, credit balances,
  purchase costs, expenses, and payment allocations: exact fixed-point money,
  likely `DECIMAL(18,2)` only if the product confirms two fractional digits.
- Product and movement quantities: fixed-point `DECIMAL` with scale based on
  actual units and historical values; preserve `branch_stock`'s current integer
  behavior unless separately approved.
- Tax rates: a dedicated fixed-point percentage/rate scale, not a money scale.
- `plans.monthly_price_kes` and `payment_transactions.amount_kes`: preserve
  integer KES semantics unless product/payment requirements explicitly change.

## Test, migration, and rollback prerequisites

### Before writing production migrations

- Confirm HostPinnacle database/user grants, MariaDB version, TLS/CA behavior,
  connection limits, storage limits, backup/restore procedures, and maintenance
  window. Keep host credentials only in the hosting secret store.
- Build a disposable MariaDB 10.11.19 environment; no test may use the live
  HostPinnacle database. Include clean-schema, import, uniqueness, FK,
  transaction rollback, concurrent checkout/repayment/stock, and session
  expiry/revocation tests.
- Bring the MariaDB schema to full parity with active SQLite, including support
  tickets, customer opening balances/allocations, payment-integrity fields,
  purchase lifecycle fields, indexes, and recent migrations. Do not reuse the
  25-table PostgreSQL DDL as if it were parity.
- Refactor all backend database work to an async repository/transaction
  boundary; move `mysql2` from development to runtime dependencies only when
  the production application will import it.
- Test migration scripts against a sanitized disposable export and rehearse
  reconciliation and restoration. Define a write freeze/cutover window; do not
  dual-write as a shortcut.

### Safe cutover and rollback outline

1. Freeze feature work and take a verified, restorable SQLite backup using a
   SQLite-aware backup procedure that accounts for WAL state.
2. Run migration and reconciliation on disposable data; obtain business and
   financial sign-off.
3. Deploy the adapter behind explicit, reviewed configuration while retaining
   SQLite as the default and preserving the source database read-only during
   validation.
4. Cut over only after backup, restore, monitoring, and rollback have been
   rehearsed. Stop writes during the final snapshot/import; never run two
   authoritative databases concurrently.
5. If validation fails, stop MariaDB writes and restore the application plus
   matching pre-cutover SQLite snapshot. Do not attempt an improvised reverse
   migration of newer records.

No production migration, connection, data export, backup, or deployment was
performed for Phase B1. Phase B2 should first approve the adapter/schema design
and implement disposable MariaDB-only tests; it must not activate a live
provider without a separate explicit approval.
