# HESABU HELA — Web POS System

A fullstack retail management platform for the Kenyan market.

- **Frontend:** React + TypeScript + Vite + Tailwind CSS (in `src/`)
- **Backend:** Node.js + Express REST API (in `server/`)
- **Database:** SQLite via better-sqlite3 (`data/hesabuhela.db`, auto-created on first run)

## Quick start

```bash
npm install
npm run server   # API on http://localhost:3001
npm run dev      # frontend on http://localhost:5173 (proxies /api to the backend)
```

On first run the backend seeds a demo business (**Nakuru Mart Ltd**) with products,
stock, customers, suppliers, expenses and a week of sales history so every module
is demonstrable. Delete `data/hesabuhela.db` to reset.

For production, build the frontend and let the API serve it:

```bash
npm run build && npm run server   # API serves dist/ on port 3001
```

## Architecture

- **Single REST API** (`server/index.js`) — every module is a set of endpoints
  under `/api`. The frontend talks to it through `src/lib/api.ts`.
- **Transactional writes:** checkout, stock adjustments, purchases and repayments
  run inside SQLite transactions on the server. Totals are always recomputed
  server-side from authoritative prices; the client never dictates amounts.
- **Inventory ledger:** `products.stock_quantity` only changes via
  `recordStockMovement()` in `server/index.js`, which writes an
  `inventory_movements` audit row in the same transaction. Negative stock is
  blocked unless the business explicitly allows it.
- **Idempotent checkout:** every sale carries an `idempotency_key`; retries
  return the original sale instead of double-charging stock.
- **M-Pesa:** `POST /api/subscription/pay` simulates a Daraja STK Push and
  confirms payment server-side after a short delay, then activates the plan.
  The frontend polls payment status. To go live with real Daraja, replace the
  simulated confirmation in `server/index.js` with the Daraja STK Push +
  callback flow (reference implementation kept in `supabase/functions/`).

## Database

Schema is created automatically by `server/db.js` (25 tables mirroring the
PostgreSQL design in `supabase/migrations/0001_initial_schema.sql`, which is
kept as the reference for a future Postgres migration). Plans are seeded from
the database — prices are never hardcoded in the frontend.

## Architecture notes

- **Tenant isolation:** every business-owned table has `business_id` and RLS policies
  built on `user_business_ids()` / `user_admin_business_ids()`.
- **Inventory:** `products.stock_quantity` is only ever changed by the
  `record_stock_movement()` function, which writes to the `inventory_movements`
  ledger inside the same transaction. Negative stock is blocked unless the
  business explicitly allows it.
- **Sales:** `complete_sale()` recomputes totals from authoritative product prices,
  validates stock, writes sale/items/payments, decrements inventory and updates
  customer balances atomically. Idempotent via `idempotency_key`.
- **Trials:** one 30-day trial per user, enforced in `complete_onboarding()`
  (server-side), not in the frontend.
- **Gross profit:** revenue minus the cost price recorded on each sale line at the
  time of sale. Revenue is never presented as profit.

## Implementation checklist

### Phase 1 — Foundation ✅
- [x] Project structure (Vite + React + TS + Tailwind v4)
- [x] Supabase client + environment configuration
- [x] App opens directly on the dashboard (no route guards); business registration added at `/signup` (per product decision reversal)
- [x] Database schema with UUIDs, FKs, indexes, constraints
- [x] RLS on all business-owned tables
- [x] Business onboarding with plan selection
- [x] Server-side 30-day trial creation (one per user)
- [x] Dashboard layout (sidebar, topbar, branch selector, notifications, subscription badge)

### Phase 2 — Inventory Engine ✅
- [x] Product categories (CRUD)
- [x] Product registration / editing / archiving (no hard delete of transacted products)
- [x] SKU generation (server-side, collision-safe)
- [x] Barcode fields + camera scanning (BarcodeDetector) with manual fallback
- [x] Cost/selling prices with automatic margin calculation
- [x] Stock movement ledger (initial, received, sold, returned, damaged, adjustment, transfer, correction)
- [x] Stock adjustments UI
- [x] Low-stock alerts (dashboard + inventory page)
- [x] CSV import/export for products
- [x] Business-level security via RLS + security-definer functions

### Phase 3 — Point of Sale ✅
- [x] POS interface with product grid, search, category filter
- [x] Cart with quantity adjustment
- [x] Discounts and tax calculation (server recomputes)
- [x] Customer selection + quick-add customer
- [x] Cash / M-Pesa reference / customer credit checkout
- [x] Atomic checkout via `complete_sale()` (idempotent)
- [x] Receipt generation + print
- [x] Sales history with receipt view

### Phase 4 — Business Operations ✅
- [x] Customers (CRUD, search, export, credit limits)
- [x] Customer repayments via `record_customer_payment()`
- [x] Customer credit report with utilisation
- [x] Suppliers (CRUD)
- [x] Purchases — receiving stock increases inventory via the ledger
- [x] Expenses with categories and monthly breakdown
- [x] Sales history with CSV export

### Phase 5 — Reports & Analytics ✅
- [x] Dashboard KPIs from real records (today's sales, revenue, gross profit, inventory value, credit, expenses)
- [x] Sales performance chart (Recharts)
- [x] Best sellers, slow movers, inventory valuation
- [x] Profit & loss report with date filters
- [x] CSV exports

### Phase 6 — Employees & Branches ✅
- [x] Employee invitations by email + role assignment
- [x] Role-based navigation (owner/admin/manager/cashier/inventory_manager/accountant)
- [x] Access revocation / suspension
- [x] Branch CRUD + branch selector in topbar
- [ ] Inventory transfers between branches (schema supports `transfer_out`/`transfer_in`; UI pending)
- [ ] Branch-level reporting filters (schema supports `branch_id`; UI pending)

### Phase 7 — SaaS Billing ✅ (code complete, needs Daraja credentials)
- [x] Subscription page with plan selection (prices from DB, never hardcoded)
- [x] M-Pesa STK Push Edge Function (service role, idempotent)
- [x] Daraja callback Edge Function (verifies amount, activates subscription)
- [x] Payment history with M-Pesa receipt numbers
- [x] Restricted mode banner on expiry (data preserved)
- [ ] Platform admin panel (separate operator area)
- [x] Trial expiry enforced on every request (no cron needed): `subscriptionState()` flips trial→expired past `trial_ends_at` and active→expired past `current_period_end`

### Phase 9 — Business Registration & Accounts ✅
- [x] `POST /api/auth/register` — creates user, business, default branch, owner membership, 30-day trial, session
- [x] `POST /api/auth/login` / `POST /api/auth/logout` — session tokens (hashed at rest, 30-day expiry)
- [x] Passwords hashed with per-user salt via Node `crypto.scrypt` + timing-safe compare
- [x] Per-request tenant scoping: every API call resolves the caller's business from the Bearer token (AsyncLocalStorage); no token = demo business
- [x] Registration page `/signup` — split-screen design, React Hook Form + Zod validation, Kenyan phone format
- [x] Sign-in page `/signin` with cross-links; landing page CTAs route to `/signup`
- [x] Sign out in the profile dropdown (revokes session server-side)

### Phase 8 — Production Readiness (in progress)
- [x] Cross-tenant isolation tests (two businesses, verify isolation + scoped mutations)
- [x] Automated API tests — `npm test` (node:test, 14 specs: isolation, roles, checkout idempotency, inventory atomicity, credit repayment, callback replay, trial expiry, production pay gate)
- [x] Browser E2E — `node e2e-checklist.mjs` (signup → POS → branches → transfers → reports → subscription → sign-out → 401 guard → sign-in)
- [ ] Storage buckets for product images / receipts / logos
- [ ] Email notifications (Resend/SendGrid)
- [ ] Deployment + custom domain hesabuhela.co.ke
- [ ] Rate limiting on sensitive endpoints

### Phase 10 — Stop-ship Hardening ✅
- [x] **AuthN/AuthZ**: every API route requires a session (Bearer token) unless public; `NODE_ENV=production` + `DEMO_ACCESS=0` → unauthenticated requests get **401** (no demo fallback); invalid/foreign membership → **403**
- [x] **Role-based authorization**: `requireRole()` guards all 31 mutating routes — catalogue (owner/admin/manager/inventory_manager), sales (+cashier), operations (+accountant), purchases, admin-only (settings/branches/employees/pay)
- [x] **Subscription enforcement server-side**: trials are exactly **30 days**; past `trial_ends_at`/`current_period_end` the API flips status to `expired`, bootstrap reports `restricted: true`, and every mutating route returns **403 `SUBSCRIPTION_EXPIRED`** (reads stay open; `/subscription/pay` is exempt so renewal always works)
- [x] **M-Pesa**: simulated activation is unreachable in production — without `DARAJA_*` config a production pay attempt returns **501**; the callback endpoint (`POST /api/subscription/mpesa/callback`, optional `DARAJA_CALLBACK_SECRET`) verifies the amount against the plan price and activates the subscription **atomically and idempotently** (replays are acknowledged but never extend the period; mismatches mark the payment `failed`)
- [x] **Demo seeding**: `seed.js` is development-only — skipped when `SEED_DEMO=0`, and in production it requires an explicit `SEED_DEMO=1`
- [x] **Branch transfers**: `POST /api/inventory/transfer` moves stock atomically between branches (source `branch_stock` must have balance; transfer + `transfer_out`/`transfer_in` ledger rows in one transaction) with a full history UI at `/app/transfers`
- [x] **Branch-filtered reporting**: `/api/dashboard` and `/api/reports` accept `branchId=`; the topbar branch selector drives the dashboard and Reports has its own branch filter
- [x] **Checkout hardening**: totals recomputed server-side (client `subtotal`/`total` ignored), discount clamped to subtotal, payment must cover the recomputed total, idempotency keys deduplicate retries, `products.min_stock_level` defaults validated
- [x] **Product mutations scoped**: PUT/archive/restore return **404** for foreign ids (no unscoped reads)

## Security rules enforced

- **No frontend secrets**: Daraja credentials exist only as server env vars (`DARAJA_CONSUMER_KEY/SECRET/SHORTCODE/PASSKEY/CALLBACK_URL`); the browser only ever sends a session Bearer token.
- **Tenant scoping**: every query is `WHERE business_id = ?` resolved from the session — never from the request body.
- **Server-side authz**: roles are re-checked per request (`requireRole`); the UI hides what you cannot do, the API refuses it.
- **Financial totals are never trusted from the frontend**: checkout recomputes prices/totals/tax, clamps discounts, and validates payments atomically in one SQLite transaction.
- **Idempotent money operations**: checkout retries dedupe on `idempotency_key`; payment callbacks dedupe on `CheckoutRequestID` with a single activation path.
- **Completed sales are never deleted**; products with history are archived, not deleted.
- **Every stock change writes an audit row** to `inventory_movements` plus an `audit_logs` entry on sensitive actions.
- **Trials/expiry enforced server-side** — the UI banner is cosmetic; the API is the gate.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | API port |
| `DB_PATH` | `data/hesabuhela.db` | SQLite file (tests use temp paths) |
| `DEMO_ACCESS` | on in dev | Set `0` to disable the unauthenticated demo fallback (always effectively off in production) |
| `SEED_DEMO` | on in dev | `0` never seeds; production requires `SEED_DEMO=1` explicitly |
| `MPESA_SIM_DELAY_MS` | `2500` | Dev simulator delay before the simulated STK callback |
| `DARAJA_*` | unset | When all set, pay initiates a real STK Push; unset in production → pay returns 501 |
| `RESEND_API_KEY` | unset | Resend API key used to deliver support tickets |
| `SUPPORT_EMAIL` | unset | Inbox that receives submitted support tickets |
| `SUPPORT_FROM_EMAIL` | unset | Verified sender address for ticket emails |

Support tickets can be submitted any time from **24/7 Support** in the app. Delivery
uses the Resend email API; configure all three support variables above with a
verified sender address for ticket submission to work.

## Testing

```bash
npm test                    # 14 API specs (node:test): isolation, roles, idempotency,
                            # atomicity, credit, callback replay, trial expiry, prod pay gate
node e2e-checklist.mjs      # Playwright browser E2E (needs dev servers running)
npm run lint                # oxlint — 0 errors
npx tsc -b && npm run build # type-check + production bundle
```
