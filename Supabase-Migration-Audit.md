# HESABU HELA Supabase Migration Audit

**Audit date:** 28 November 2026  
**Scope:** Read-only review of the current application and proposed SQLite-to-Supabase PostgreSQL migration.

> **Historical reference only — superseded.** Supabase is not the selected
> PostgreSQL target. Do not follow this document's Supabase Auth, RLS, Edge
> Function, or UUID recommendations. The approved target is the standalone
> Neon-compatible schema documented in [Neon-Migration-Plan.md](./Neon-Migration-Plan.md)
> and [Neon-Schema-Mapping.md](./Neon-Schema-Mapping.md). Express-managed
> authentication, scrypt passwords, bearer sessions, and SQLite as the active
> database remain in place.

> **Status: Not ready to migrate.** The application currently uses React, TypeScript, Vite, Express, and SQLite. Supabase is present as a migration and Edge Function scaffold, but the application’s frontend authentication and data access are still routed through Express and SQLite.
>
> This audit did not edit application code, read business-row contents, apply SQL migrations, access production data, or deploy anything.

## Executive summary

The PostgreSQL migration is not a drop-in replacement for the existing SQLite database. It omits branch-level stock and inventory transfers, changes integer IDs to UUIDs, replaces local users/sessions with Supabase Auth, and differs in sales, subscription, and inventory behavior.

The highest-risk items are:

1. Payment callbacks are not sufficiently authenticated or validated in the current SQLite flow. The Supabase callback also updates payment and subscription state separately and acknowledges errors with HTTP 200.
2. Tenant ownership checks are missing or incomplete in stock, checkout, and some update/read paths. A PostgreSQL stock function scopes membership but updates a product by ID without also scoping the product to that business.
3. PostgreSQL RLS does not consistently preserve the API’s role permissions, stock-ledger controls, or expired-subscription restrictions.
4. The PostgreSQL schema has no equivalent for SQLite’s `branch_stock` or `inventory_transfers`.
5. The migration’s branding and pricing seeds differ from the existing HESABU HELA configuration. **Do not apply these seeds as written. Do not change current branding or pricing as part of this migration.**

## Priority findings

### Critical

#### C1 — Payment callback can mark a payment complete without robust verification

The SQLite callback’s shared-secret check is optional, and the amount comparison is conditional on receiving a finite amount. A callback with the checkout ID but missing amount can therefore bypass that amount check and continue to payment completion. The checkout ID is returned to the caller, so it is not sufficient proof by itself.

**Evidence:** [`server/index.js`](server/index.js) around lines 1022–1029, 1065–1093; [`supabase/functions/mpesa-callback/index.ts`](supabase/functions/mpesa-callback/index.ts) around lines 19–41.

**Recommendation:** Authenticate or independently verify callbacks with the payment provider; require all transaction fields; validate amount, currency, business, and transaction state; make completion idempotent and transactional. Insert a pending payment before initiating STK to avoid callback-before-row races.

### High

#### H1 — Tenant ownership is not enforced consistently

SQLite checkout accepts customer and branch IDs without consistently proving they belong to the authenticated business, then updates customer credit by ID alone. The PostgreSQL `complete_sale` function similarly updates a customer by ID without verifying business ownership. Stock movement accepts a branch ID without a consistent same-business check. PostgreSQL `record_stock_movement` checks membership against the supplied business but selects and updates the product by ID alone.

**Evidence:** [`server/index.js`](server/index.js) around lines 204–219, 592–652; [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql) around lines 712–736 and 833–838.

**Recommendation:** Validate ownership of every referenced customer, product, branch, supplier, and category. Scope every query/update by `business_id`; add tenant-aware composite foreign keys where practical.

#### H2 — Some update routes return an unscoped record

Several routes scope the update but re-fetch the result by ID without business scope. This can disclose another business’s record if its ID is known or guessed.

**Evidence:** [`server/index.js`](server/index.js) around lines 676–682, 723–729, 818–824, and 880–885.

**Recommendation:** Scope both the update and the returned-row query by business; return not-found for records outside the caller’s tenant.

#### H3 — RLS write rules do not consistently match API roles and restrictions

Several PostgreSQL write policies permit active business members to write products, customers, purchases, or expenses without consistently enforcing the role groups used by Express. Direct PostgREST writes may bypass route permissions or stock-ledger logic. The migration also lacks an equivalent expired-subscription write gate.

**Evidence:** [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql) around lines 133, 296–297, 362–365, 421–422, 473–474, and 596–597; API role and subscription middleware in [`server/index.js`](server/index.js) around lines 18–145.

**Recommendation:** Enforce tenant, role, branch, and entitlement rules at the database boundary. Restrict sensitive writes to narrowly scoped transactional functions, and explicitly limit function execution privileges.

#### H4 — No PostgreSQL equivalent for branch stock and inventory transfers

SQLite defines `branch_stock` and `inventory_transfers`; the migration does not. SQLite also has product-level stock alongside optional branch stock, creating two balances that can diverge. The branch-stock backfill only runs when that table is empty.

**Evidence:** [`server/db.js`](server/db.js) around lines 21–318 and 328–337; transfer routes in [`server/index.js`](server/index.js) around lines 1108–1158.

**Recommendation:** Define the source of truth for inventory, transfer states, positive quantities, actor/audit data, same-business constraints, and atomic stock movement for both branches.

#### H5 — Supabase payment callback is non-atomic and acknowledges errors

The Edge Function updates the payment transaction and subscription separately. Its catch path returns HTTP 200, potentially acknowledging a failed operation to the provider. The STK function uses a hard-coded Safaricom sandbox URL.

**Evidence:** [`supabase/functions/mpesa-callback/index.ts`](supabase/functions/mpesa-callback/index.ts) around lines 49–64 and 90–93; [`supabase/functions/mpesa-stk-push/index.ts`](supabase/functions/mpesa-stk-push/index.ts) around lines 91–102.

**Recommendation:** Complete payment and subscription changes through one idempotent database transaction. Handle retryable errors explicitly and configure the provider environment through server-side secrets.

### Medium

#### M1 — The Supabase-specific Auth proposal does not match the approved architecture

The application uses SQLite users, scrypt password hashes, and hashed bearer-token sessions. The Supabase candidate expected `auth.users` and UUID profiles; that candidate is not the approved architecture. Neon will store the existing Express user/password/session model. No Supabase Auth migration is authorized.

**Evidence:** [`server/db.js`](server/db.js); [`src/lib/auth.ts`](src/lib/auth.ts); [`server/index.js`](server/index.js).

**Approved direction:** Keep Express authentication and store scrypt hashes, hashed random bearer sessions, expirations, and revocation in PostgreSQL. Revoke SQLite sessions at a separately approved cutover.

#### M2 — Sales behavior differs

SQLite supports credit sales without payment, covered by the existing credit test. PostgreSQL `complete_sale` rejects a positive-total sale when the paid amount is less than the total. Discount handling and negative-stock behavior also require parity verification.

**Evidence:** [`tests/credit.test.mjs`](tests/credit.test.mjs); [`server/index.js`](server/index.js) around lines 621–652; migration function in [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql) around lines 772–844.

**Recommendation:** Specify and test credit sales, discount clamping, payment allocation, stock concurrency, and negative-stock settings before cutover.

#### M3 — Purchase deletion does not reverse inventory effects

Purchase creation changes inventory, but the delete route removes the purchase without a corresponding stock/ledger reversal.

**Evidence:** [`server/index.js`](server/index.js) around lines 781.

**Recommendation:** The current SQLite delete route removes the purchase (and cascaded items) without reversing stock; generic movement references may remain dangling. Preserve this existing behavior in Phase A and flag the future immutable/soft-delete/reversal decision rather than inventing a rule.

#### M4 — Branch access, reporting, and plan limits need parity checks

The PostgreSQL schema has `branch_members`, but branch membership is not consistently enforced across policies/functions. SQLite reports can filter sales by branch while some inventory valuation and supplier-spend totals remain business-wide. Plan `max_users` and `max_branches` values need enforcement checks in invite and branch creation flows. PostgreSQL onboarding accepts `p_branch_count` but creates only one default branch.

**Evidence:** [`server/index.js`](server/index.js) around lines 1172–1193 and 1258–1264; [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql) around lines 641–695.

**Recommendation:** Define branch visibility and report semantics, then enforce plan limits in transactional creation flows.

#### M5 — Environment and API hardening require deployment review

Express uses permissive CORS; demo access is disabled based on `NODE_ENV`; server scripts do not load `.env` themselves. Public Vite Supabase configuration must be distinguished from service-role, email-provider, and Daraja secrets. Rate limiting is still needed for authentication and payment endpoints.

**Evidence:** [`server/index.js`](server/index.js) around lines 18–109; [`package.json`](package.json); [`.env.example`](.env.example); [`README.md`](README.md).

**Recommendation:** Restrict production CORS, validate required production configuration at startup, store privileged credentials only in server/Edge secrets, and rate-limit sensitive endpoints.

## SQLite and PostgreSQL schema mismatches

SQLite has 25 tables. Important object-level differences:

| Area | SQLite | PostgreSQL migration | Impact |
|---|---|---|---|
| Identity and sessions | `users`, `sessions` | Supabase `auth.users`, `profiles` | Requires account/session migration and UUID mapping. |
| Branch inventory | `branch_stock`, `inventory_transfers` | No equivalent | Branch stock and transfer history have nowhere to migrate. |
| Membership and trials | `business_members`; trial state in current subscription logic | Adds `branch_members`, `subscription_trials` | Membership and trial history require explicit mapping. |
| Plan features | JSON text on `plans` | Normalized `plan_features` | Requires a transformation and parity checks. |
| IDs | Mostly auto-increment integers | UUIDs | All primary/foreign/polymorphic references need a durable mapping. |
| Inventory references | Integer polymorphic `reference_id` | UUID | Cannot be copied or cast safely without reference-type-aware mapping. |

Overlapping tables also differ in fields, types, and constraints:

- Businesses, members, and branches have different creator, inviter, acceptance, and manager metadata.
- Plans and subscriptions differ in feature representation, timestamps, billing fields, and trial representation.
- PostgreSQL payment records add currency, merchant request, and callback fields and stricter checks.
- PostgreSQL products and movements add creator metadata and constraints; SQLite also stores separate branch stock.
- Purchases and sales differ in metadata, checks, and credit-sale behavior.
- PostgreSQL customer payments add sale and receiver references absent from SQLite.
- PostgreSQL expenses add receipt/recorder fields.
- Notifications and audit logs add user linkage; audit details change from text to JSONB and entity IDs change to UUID.
- SQLite monetary values use `REAL`; PostgreSQL uses `numeric` types.
- SQLite and PostgreSQL have different defaults and checks; both need tenant-aware relationship enforcement.

**Evidence:** SQLite DDL and migrations in [`server/db.js`](server/db.js) around lines 21–380; PostgreSQL schema and functions in [`supabase/migrations/0001_initial_schema.sql`](supabase/migrations/0001_initial_schema.sql).

## Recommended schema and database-function changes

1. Add branch stock and transfer tables with same-business constraints, status lifecycle, actor metadata, and transactional transfer functions.
2. Choose one inventory source of truth; prevent stock balances from drifting between product and branch representations.
3. Create an explicit integer-to-UUID mapping for every table and dependent reference. Do not cast integer IDs or polymorphic references directly.
4. Add tenant-aware foreign keys and business predicates for every cross-entity reference.
5. Define monetary precision, allowed statuses, credit behavior, discount rules, negative-stock behavior, and payment allocation to match approved current functionality.
6. Route inventory, sales, purchases, credit payments, and subscription activation through transactional, idempotent functions with correct row locking.
7. Test composite ownership, branch membership, roles, active subscription requirements, and direct PostgREST write restrictions.
8. Reconcile PostgreSQL seed data against approved HESABU HELA configuration before any migration run.

## Historical Supabase authentication proposal — not approved

This section's earlier Supabase-specific proposal is superseded. Keep Express
as the authentication authority. The Neon mapping stores scrypt password
hashes, hashed bearer tokens, 30-day expiry, revocation timestamps, and business
memberships. Do not enable Supabase Auth or copy Supabase identity assumptions.

## Security fixes before migration

1. Require provider-authenticated or independently verified M-Pesa callbacks; validate required amount and transaction fields.
2. Make payment, subscription, and audit updates one atomic, idempotent operation.
3. Scope every customer, product, branch, supplier, and category reference to the authenticated business.
4. Scope update responses as well as update statements.
5. Correct the `record_stock_movement` product scoping bug and verify all `SECURITY DEFINER` functions’ search paths and grants.
6. Enforce role, tenant, subscription, and stock-ledger rules in the Express/PostgreSQL application layer; the approved Neon foundation does not introduce Supabase RLS.
7. Restrict production CORS, disable demo access in production, validate runtime configuration, and rate-limit login/payment routes.
8. Avoid purchase deletion without inventory reversal or an explicitly approved immutable/soft-delete model.

## Features and configuration to preserve

Preserve HESABU HELA branding and the approved plan prices: **Mwananchi Starter (KES 280), Mwananchi Standard (KES 480), Mwananchi Business (KES 720), and Mwananchi Premium (KES 1,000)**. The earlier stale brand/price warning about the Supabase candidate is withdrawn; use the approved Neon schema and its plan seeds.

Also preserve and validate:

- 30-day trials and restrictions after expiry.
- Roles, business membership, invitations, and multi-branch workflows.
- Branch stock, inventory transfers, and branch reports.
- Sales, receipts, customer credit, and customer payments.
- Purchases, expenses, notifications, and audit history.
- M-Pesa STK and callback workflows.
- Existing plan entitlements and limits.

## Phased implementation and acceptance tests

### Phase 1 — Baseline and mapping

Document every SQLite table, column, index, constraint, and reference with its PostgreSQL destination or explicit exclusion.

**Acceptance:** Reviewed mapping for all 25 SQLite tables, integer-to-UUID reference mapping, and approved plan/branding configuration.

### Phase 2 — Schema, constraints, and functions

Add missing branch inventory/transfer objects and tenant-aware relationships; implement transactional functions.

**Acceptance:** Tests cover same-business references, cross-business rejection, transfer atomicity, concurrent stock changes, credit sales, discounts, negative-stock settings, and idempotent retries.

### Phase 3 — Authorization (historical sequencing)

Keep Express authorization canonical and align it with tenant-safe PostgreSQL operations. Supabase RLS and function grants are not part of this phase.

**Acceptance:** Authenticated role tests show permissions match current Express behavior; direct writes cannot bypass role checks, subscription restrictions, or stock ledgers.

### Phase 4 — Auth integration

Keep the existing Express authentication contract; plan the future SQLite-to-PostgreSQL credential/session transition and membership mapping.

**Acceptance:** Signup/login/password reset, multiple memberships, invitations, role display, token expiry, logout, and legacy-session revocation work as specified.

### Phase 5 — Payment hardening

Secure callbacks and make payment/subscription completion atomic.

**Acceptance:** Missing/invalid amount, duplicate callback, wrong checkout ID, wrong business, failed verification, and database failure cannot activate an unpaid subscription.

### Phase 6 — Staging migration and cutover rehearsal

Migrate a controlled copy, reconcile totals, and exercise rollback. Do not use production data for unapproved testing.

**Acceptance:** Counts, financial totals, inventory quantities, branch transfers, customer balances, subscriptions, and payment history reconcile; rollback procedure is exercised.

### Phase 7 — Production cutover

Proceed only after explicit approval and successful acceptance tests. This audit does not authorize or perform a production migration or deployment.

## Existing automated tests and validation

Existing API tests cover checkout, credit, isolation, payments, roles, support, and trials, using SQLite. No PostgreSQL/RLS integration tests were found; branch-transfer and purchase/expense migration coverage is also absent.

The configured `npm test` command was run and failed on Windows: `node --test tests/` treats `tests/` as a module path and reports `Cannot find module ...\tests`. This is a test-runner configuration issue; it does not establish whether the individual test files pass.

## Audit conclusion

**Do not apply the old Supabase migration.** Use the standalone Neon schema and plan documents instead. Before a future data migration, resolve tenant and callback security, preserve branch inventory/transfers and current purchase-delete behavior, and establish PostgreSQL integration and reconciliation tests. Preserve HESABU HELA branding and plan pricing.
