# HESABU HELA — Neon PostgreSQL Migration Plan

## Status and scope

Phase A prepares a PostgreSQL schema and migration runner only. It does not
connect to Neon, change the running database, migrate records, deploy services,
or change the active SQLite application. SQLite remains the source of truth
until a separately approved cutover.

The canonical application authentication and payment integrations remain in
Express. The existing scrypt password hashes, random bearer tokens stored as
SHA-256 hashes, 30-day sessions, and business-wide access for authorized
business members are retained. The Neon schema does not use Supabase Auth,
Supabase roles, Edge Functions, or Supabase-specific RLS assumptions.

## Approved product and subscription behavior

- HESABU HELA is the only brand.
- Mwananchi Starter: KSh 280/month.
- Mwananchi Standard: KSh 480/month.
- Mwananchi Business: KSh 720/month.
- Mwananchi Premium: KSh 1,000/month.
- Eligible new accounts receive a 30-day trial without a payment card. Trial
  subscription creation is represented by `start_business_trial`.
- A trial is operational only while its end time is in the future. Active
  subscriptions are operational while their period is valid. `past_due`,
  `expired`, `cancelled`, missing, and expired trials are restricted.
- `business_operations_allowed` centralizes that subscription predicate.
  Future protected Express routes/transactions must check it; renewal and
  payment-completion operations must remain available while restricted.
- Restriction blocks business writes, not reads or deletion/retention of
  existing business records. Do not cascade-delete records on expiry.
- Sales may be paid, partially paid, or unpaid credit sales. Sale lines and
  outstanding balances remain representable in the PostgreSQL schema.
- Inventory transfers remain immediate and atomic: source stock is deducted,
  destination stock is added, a transfer is recorded, and both stock movements
  are written in one transaction.

## Authentication and tenant model

PostgreSQL `users` stores the existing Express account identity and scrypt
`password_hash`; it does not point to `auth.users`. `sessions` stores a unique
64-character lowercase SHA-256 token hash, user/business membership, expiry,
creation time, and nullable `revoked_at`. The Express layer must continue
returning the random bearer token only to the client and storing only its hash.
Use the existing 30-day expiry and set `revoked_at` on logout or administrative
revocation.

`business_members` stores membership email, role, status, and optional user
link. Every business operation is scoped from the verified Express session,
not a client-supplied business ID. Members retain business-wide access; branch
membership restrictions are not introduced by this migration.

Before any cutover, revoke every SQLite session and require users to
authenticate against the selected PostgreSQL-backed Express authentication
store. Do not copy session bearer tokens. Preserve or deliberately map user
IDs only as part of a separately reviewed data migration.

## PostgreSQL foundation

- `server/postgres/migrations/001_initial_schema.sql` defines the 25 existing
  application tables with integer identity keys, explicit foreign keys,
  business-scoped constraints, indexes, NUMERIC financial/quantity values, and
  JSONB structured data.
- Business-owned cross-table references use composite business/id foreign keys.
  `sale_items`, `sale_payments`, `purchase_items`, and `branch_stock` include a
  business key so the database can reject cross-tenant references.
- Receipt numbers are unique within each business. The allocation function
  uses a PostgreSQL sequence, which is atomic and may leave harmless gaps.
- Payment idempotency keys are unique within a business. Provider checkout IDs
  and M-Pesa receipt numbers are unique.
- Plan seeding is insert-only and uses the approved HESABU HELA names, prices,
  limits, and existing feature labels.
- Purchases, sales, payments, stock movements, and transfers retain integer
  identifiers for compatibility. Monetary values use `NUMERIC(14,2)` or
  `NUMERIC(12,2)`; fractional inventory quantities use `NUMERIC(14,3)`.

The runner is intentionally separate from `server/db.js` and the normal
`npm run server` startup:

```powershell
# Only after DATABASE_URL points to an explicitly approved non-production DB:
npm run db:pg:migrate
```

`DATABASE_URL` is used only when the explicit PostgreSQL runner is invoked.
The pool is bounded (default maximum 5, configurable from 1 to 20) and has
connection/idle timeouts. The runner applies sorted numeric migrations in
transactions, takes a transaction-scoped PostgreSQL advisory lock, records
version/name/SHA-256 checksum, skips matching versions, and rejects edits to
already-applied files. Do not run it against a real Neon database in Phase A.

Future deployment readiness should be a separate health check that verifies a
database connection and the latest required migration version. The provided
`checkPostgresReadiness` checks connectivity and returns the latest applied
migration; it is not wired into the SQLite server or deployment health route.

## Transaction and payment requirements

All authoritative business writes stay behind Express and run in PostgreSQL
transactions. Do not give the browser direct database credentials.

1. **Sales and stock deduction:** lock product/branch-stock rows in a stable
   order; validate tenant ownership and available stock; recalculate prices,
   discounts, tax, and totals server-side; insert sale, lines, and payments;
   update stock, customer balance, movements, and audit record atomically.
   Lock/check idempotency before making any change. An empty payment list must
   continue to create an unpaid credit sale.
2. **Inventory transfers:** `transfer_inventory_now` locks both branch balance
   rows in deterministic branch order, checks source quantity, updates both
   balances, and inserts the transfer and paired movement records atomically.
3. **Customer repayments:** lock the customer row, reject overpayment, insert
   the repayment and update the balance in the same transaction.
4. **Subscription payments:** Express remains the canonical Daraja integration
   and verifies the provider callback, checkout/merchant identifiers, amount,
   and receipt before calling the database completion path.
   `complete_subscription_payment` locks the payment then subscription row,
   validates amount/state/receipt, and updates payment and subscription in one
   transaction. A repeated successful checkout is idempotent and cannot extend
   the paid period twice.
5. **M-Pesa callback replay:** enforce unique provider checkout/receipt values
   and use the locked payment row as the serialization point. Do not accept a
   callback as proof of provider origin solely because it contains a checkout
   ID or shared secret.
6. **Receipt allocation:** call `allocate_sale_receipt` and insert the sale in
   one transaction. Sequence allocation is concurrency-safe; gaps on rollback
   are expected. The business/receipt unique constraint remains the final guard.

Live Daraja payments remain disabled for this phase. No STK Push or Safaricom
production endpoint was called. The environment template leaves Daraja
credentials and the callback secret empty and does not select a live
environment.

## Security safeguards and known follow-up

- Preserve Express scrypt authentication and hashed bearer sessions.
- Apply authentication/payment rate limits before PostgreSQL cutover.
- Replace permissive production CORS with an explicit allowlist and configure
  secure HTTP headers (for example, Helmet) before deployment.
- Keep `DATABASE_URL`, Daraja credentials, callback secrets, and email-provider
  keys server-only; never use `VITE_*` for secrets or commit actual credentials.
- Enforce tenant and role authorization in Express on every request. Composite
  foreign keys prevent cross-business relationships but do not replace
  authorization. The future database role must not be used by browser clients.
- Keep subscription checks on every protected business operation and exempt
  renewal/payment completion only as needed to restore access.
- Revoke all SQLite sessions during cutover.

The current Express app uses permissive `cors()` and has no authentication
rate-limiter configured; these are known pre-deployment hardening tasks, not
silently addressed by the schema migration.

## Preserved behavior and unresolved decisions

- The SQLite purchase-delete route deletes the purchase header (and cascaded
  purchase items) without a compensating stock movement. The related generic
  inventory movement can retain a now-dangling purchase reference. Preserve
  this current behavior in Phase A documentation; decide separately whether a
  future product change should prohibit deletion, soft-delete, or reverse stock.
  Do not invent a reversal rule as part of this migration.
- SQLite stores both `products.stock_quantity` and optional `branch_stock`
  balances. The new schema keeps both values and does not silently assume they
  reconcile. Define reconciliation/backfill and source-of-truth rules before
  importing data.
- Trial eligibility beyond a new business registration (for example, whether
  a returning user or a second business may receive another trial) is not
  specified by the current schema. Phase B must preserve current registration
  behavior and settle abuse-prevention policy before adding a new restriction.
- Audit/movement `entity_id` and `reference_id` are polymorphic integer fields;
  their references cannot be represented as ordinary foreign keys without a
  typed redesign. Map these only when the reference type is verified.
- The database foundation has no row-level security. The selected architecture
  is Express-managed authentication and authorization; do not copy any
  Supabase RLS assumptions.

## Phase B entry instructions

Phase B must be separately authorized and must not begin by pointing at
production data:

1. Review and approve `Neon-Schema-Mapping.md`, the schema, all open decisions,
   and this plan. Keep the existing SQLite file and a verified backup untouched.
2. Configure an explicitly disposable PostgreSQL database and set
   `POSTGRES_TEST_DATABASE_URL` only in the test process. Run the optional
   PostgreSQL integration test and all SQLite tests/builds.
3. Implement a PostgreSQL repository/backend behind an explicit configuration
   switch while leaving SQLite as the default and rollback path. Do not let
   ordinary server startup run migrations.
4. Port Express auth/session operations using scrypt, SHA-256 token hashes,
   30-day sessions, membership/role checks, revocation, login throttling, strict
   CORS, and secure headers.
5. Port sales, purchases, repayments, transfers, and subscriptions using the
   transaction requirements above. Add route-level integration tests for
   tenant isolation, concurrent stock, credit sales, duplicate payments, and
   restricted subscriptions.
6. Keep Daraja live payments disabled. Do not deploy or contact production
   payment endpoints.
7. Rehearse a separately approved data migration against a sanitized copy,
   reconcile all rows and financial/inventory balances, and document rollback.
   No production import, cutover, deployment, or session revocation is
   authorized by Phase A.
