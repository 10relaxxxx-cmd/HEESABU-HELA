# HELATRAK — Smart Business Management

A fullstack retail management platform for the Kenyan market.

- **Frontend:** React + TypeScript + Vite + Tailwind CSS (in `src/`)
- **Backend:** Node.js + Express REST API (in `server/`)
- **Database:** SQLite via better-sqlite3 for local development/recovery; MariaDB via `mysql2/promise` for converted production authentication paths.

## Quick start

```bash
npm install
npm run server   # API on http://localhost:3001
npm run dev      # frontend on http://localhost:5173 (proxies /api to the backend)
```

Use Node.js 22.12 or later for the current Vite toolchain and the Express
script's native optional `.env` loader.
Copy `.env.example` to `.env` for local server configuration; `.env` is ignored
by Git. Keep Daraja credentials in this server-only file or a deployment secret
manager, never in `VITE_*` variables.

On first run the backend seeds a demo business (**Nakuru Mart Ltd**) with products,
development-only admin access as **admin** / **admin**, and other representative retail data.
stock, customers, suppliers, expenses and a week of sales history so every module
is demonstrable. For isolated development, set `DB_PATH` to a new disposable
file; do not delete or replace an active SQLite database or its WAL/SHM files.

The MariaDB runtime and business API conversion are implemented, and production
requires MariaDB rather than falling back to SQLite. However, the application
has not been verified against a real MariaDB 10.11.19 engine or deployed to
HostPinnacle. Production initialization remains a separate, explicitly
approved operation; do not treat mocked tests or a successful build as
real-engine verification.

For local development only, build the frontend and let the API serve it:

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
- **M-Pesa:** automatic subscription payment initiation and callbacks are
  disabled in production, including when sandbox credentials are configured.
  The subscription UI communicates that payments are unavailable. A
  development-only simulator and mocked/sandbox Daraja foundation remain in
  local test paths; neither is a real payment. The existing STK integration is
  PayBill-oriented and not the approved Buy Goods integration for Till `3628028`.

## Database

The SQLite schema is created by `server/db.js` for local development and
recovery only; production startup rejects SQLite. `DB_PROVIDER=mariadb` loads
the async MariaDB pool without importing or opening SQLite. Authentication,
session, registration, bootstrap, plan, subscription-read, and business API
operations use MariaDB; any unhandled API operation fails closed with HTTP 503.
The separate Neon-compatible schema in `server/postgres/` remains
preparation-only.
`mysql2` is used by the runtime and explicit migration CLI; application startup
never runs migrations. The MariaDB business APIs are implemented, but have not
been validated against a MariaDB engine. The guarded CLI requires explicit
production confirmation, exact database identity, MariaDB 10.11.19, and is
pinned through migration 007. Production migration and deployment remain
blocked pending isolated engine validation. Migrations 004 and 006 provision
subscription plans and email-OTP persistence for fresh registration;
migration 007 adds Google identity and OAuth state storage. Email verification
uses the configured server-side SMTP mailbox. Google OAuth uses verified
Google ID tokens and is unavailable until its protected server settings and
Google Cloud Console callback are configured. See
[MariaDB-Migration-Plan.md](./MariaDB-Migration-Plan.md) before any future
migration work and [MariaDB-Operations.md](./MariaDB-Operations.md) for
hosting, backup, and rollback prerequisites. Plans are seeded from the
database — prices are never hardcoded in the frontend.
SQLite applies a versioned payment-integrity migration that uniquely indexes
non-empty M-Pesa checkout IDs, merchant request IDs, and receipts. If legacy
duplicates exist, startup stops that migration and reports only the conflicting
payment row IDs; it never deletes or merges payment history.

## Architecture notes

- **Tenant isolation:** Express resolves the business from its authenticated
  session and scopes SQLite queries by business. The Neon target adds
  business-scoped composite foreign keys; these do not replace Express
  authorization.
- **Inventory:** `recordStockMovement()` in `server/index.js` updates the
  product balance and inventory ledger in the same SQLite transaction.
- **Sales:** Express recomputes prices/totals and performs sale, payment, stock,
  and customer-balance changes in a SQLite transaction. Idempotency uses
  `idempotency_key`; unpaid/partial credit sales remain supported.
- **Trials:** Express registration creates a 7-day trial without a payment
  card. PostgreSQL trial creation and subscription-state rules are specified
  separately in [Neon-Migration-Plan.md](./Neon-Migration-Plan.md).
- **Gross profit:** revenue minus the cost price recorded on each sale line at the
  time of sale. Revenue is never presented as profit.

## Implementation checklist

### Phase 1 — Foundation ✅
- [x] Project structure (Vite + React + TS + Tailwind v4)
- [x] Express API and SQLite database configuration (active)
- [x] App opens directly on the dashboard (no route guards); business registration added at `/signup` (per product decision reversal)
- [x] SQLite schema with integer IDs, foreign keys, indexes, and constraints
- [x] Business onboarding with plan selection
- [x] Server-side 7-day trial creation (one per user)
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
- [x] Business-level authorization through the Express API

### Phase 3 — Point of Sale ✅
- [x] POS interface with product grid, search, category filter
- [x] Cart with quantity adjustment
- [x] Discounts and tax calculation (server recomputes)
- [x] Customer selection + quick-add customer
- [x] Cash / M-Pesa reference / customer credit checkout
- [x] Atomic, idempotent checkout through Express and SQLite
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

### Phase 7 — SaaS Billing ✅ (SQLite implementation; live Daraja disabled)
- [x] Subscription page with plan selection (prices from DB, never hardcoded)
- [x] Express M-Pesa flow and payment history
- [x] Server-side callback validation and atomic SQLite subscription activation
- [x] Payment history with M-Pesa receipt numbers
- [x] Restricted mode banner on expiry (data preserved)
- [ ] Platform admin panel (separate operator area)
- [x] Trial expiry enforced on every request (no cron needed): `subscriptionState()` flips trial→expired past `trial_ends_at` and active→expired past `current_period_end`

### Phase 9 — Business Registration & Accounts ✅
- [x] `POST /api/auth/register` — creates user, business, default branch, owner membership, 7-day trial, session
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
- [ ] Email notifications (SMTP)
- [ ] Deployment + custom domain helatrak.co.ke
- [ ] Rate limiting on sensitive endpoints

### Phase 10 — Stop-ship Hardening ✅
- [x] **AuthN/AuthZ**: every non-public API route requires an active SQLite session (Bearer token); unauthenticated/expired/revoked sessions get **401**; invalid or suspended membership → **403**
- [x] **Role-based authorization**: `requireRole()` guards all 31 mutating routes — catalogue (owner/admin/manager/inventory_manager), sales (+cashier), operations (+accountant), purchases, admin-only (settings/branches/employees/pay)
- [x] **Subscription enforcement server-side**: new trials are exactly **7 days**; existing 30-day trials retain their original expiry. Past `trial_ends_at`/`current_period_end` the API flips status to `expired`, bootstrap reports `restricted: true`, and every mutating route returns **403 `SUBSCRIPTION_EXPIRED`** (reads stay open; `/subscription/pay` is exempt so renewal always works)
- [x] **M-Pesa**: simulated activation is unreachable in production; live Daraja requests are disabled in this phase; callback completion remains server-side and idempotent
- [x] **Demo seeding**: `seed.js` is development-only — skipped when `SEED_DEMO=0`, and in production it requires an explicit `SEED_DEMO=1`
- [x] **Branch transfers**: `POST /api/inventory/transfer` moves stock atomically between branches (source `branch_stock` must have balance; transfer + `transfer_out`/`transfer_in` ledger rows in one transaction) with a full history UI at `/app/transfers`
- [x] **Branch-filtered reporting**: `/api/dashboard` and `/api/reports` accept `branchId=`; the topbar branch selector drives the dashboard and Reports has its own branch filter
- [x] **Checkout hardening**: totals recomputed server-side (client `subtotal`/`total` ignored), discount clamped to subtotal, payment must cover the recomputed total, idempotency keys deduplicate retries, `products.min_stock_level` defaults validated
- [x] **Product mutations scoped**: PUT/archive/restore return **404** for foreign ids (no unscoped reads)

## Security rules enforced

- **No frontend secrets**: database URLs, Daraja credentials, and callback secrets are server-only; none belong in `VITE_*` variables.
- **Express is canonical**: authentication, business authorization, and M-Pesa callbacks remain in Express. Supabase Auth and Supabase Edge Functions are not enabled or part of the approved Neon architecture.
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
| `DB_PATH` | `data/helatrak.db` | SQLite file (tests use temp paths); startup safely migrates the previous local database file |
| `DB_PROVIDER` | `sqlite` | `sqlite` for local development/recovery; production must use MariaDB |
| `CORS_ORIGINS` | local Vite origins in development | Comma-separated exact browser origins; production requires HTTPS origins |
| `FRONTEND_DIST_DIR` | local dist in development | Set the absolute HELATRAK build path explicitly on cPanel |
| `SEED_DEMO` | on in dev | `0` never seeds; production requires `SEED_DEMO=1` explicitly |
| `MPESA_SIM_DELAY_MS` | `2500` | Development-only simulator delay; it does not send or settle a real M-Pesa payment |
| `DARAJA_ENV` | unset | Supported values are `sandbox` and `production`; `production` is intentionally rejected. Leave unset when credentials are absent |
| `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE`, `DARAJA_PASSKEY`, `DARAJA_CALLBACK_URL`, `DARAJA_CALLBACK_SECRET` | unset (shortcode example: `174379`) | Server-only Daraja configuration. The current sandbox foundation is PayBill-oriented, not Buy Goods for Till `3628028`; production payments remain disabled |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | unset/example only | Authenticated SMTP settings; `SMTP_PASS` is a protected secret and must not be committed |
| `SUPPORT_EMAIL` | unset | Inbox that receives submitted support tickets |
| `EMAIL_OTP_SECRET` | unset | Server-only HMAC secret for email verification OTPs; required for MariaDB |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | unset | Optional server-only Google OAuth 2.0 configuration; callback must be registered in Google Cloud Console |
| `ASSISTANT_PROVIDER` | `openai-compatible` | Server-side structured-output provider (`openai` or an OpenAI-compatible endpoint) |
| `ASSISTANT_MODEL` | `gpt-4o-mini` | Provider model name |
| `ASSISTANT_API_KEY` | unset | Server-only AI provider credential; never expose with a `VITE_` prefix |
| `ASSISTANT_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible API base URL; HTTPS is required except for localhost |
| `ASSISTANT_TIMEOUT_MS` | `15000` | Provider request timeout, bounded to 1–60 seconds |
| `AUTH_PROVIDER` | `express` | Express is the sole supported authentication provider |
| `DATABASE_URL` | unset | Server-only Neon/PostgreSQL URL used only by the explicit migration runner; SQLite startup ignores it |
| `POSTGRES_POOL_MAX` | `5` | Maximum PostgreSQL pool size for the standalone migration/readiness tools (1–20) |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_SSL` | unset/example only | MariaDB runtime and guarded migration CLI configuration; no credentials are committed |

## AI Product Assistant

The floating assistant is available to the same catalogue roles as product and
inventory management. It uses the authenticated MariaDB tenant and existing
product, inventory movement, and audit records. Read-only requests return
business-scoped results; product, stock, and price changes remain proposals
until the user reviews and explicitly confirms them. Bulk product proposals are
limited to 50 rows and support row edits/removal. Confirmed rows are processed
transactionally with per-row rollback and persistent idempotency.

The provider receives only the user's bounded request/history. It returns a
strict structured proposal; it cannot select a tenant, issue SQL, or commit a
change. The assistant uses `/api/assistant/propose`, `/api/assistant/confirm`,
and `/api/assistant/cancel` on the existing same-origin API. With no provider
credentials configured, it returns a clear unavailable response.

Use ordinary language, for example: `I bought 50 packets of unga at 120 bob each. Sell them at 150.` The assistant uses synthetic English/Kiswahili examples in `server/mariadb/assistant-language.js` to guide structured output. An ambiguous add request or unclear package conversion must be clarified; all mutations still require review. These examples are prompt guidance, not model fine-tuning. Run `node --test tests/assistant-language.test.mjs` for offline guidance and trial-policy checks. Real provider interpretation should be evaluated against the examples before deployment.

Migration `008_ai_assistant_operations.sql` adds the MariaDB-only, tenant/user-
scoped proposal and idempotency store. It has not been executed; review and
apply it through the existing guarded MariaDB migration process before enabling
the assistant in production. No database provider or schema migration was run
as part of this source change.

The Daraja callback secret is currently carried as a query parameter. Express
error logging redacts query parameters whose names contain `secret`, and no
request-URL logger is configured. Reverse proxies and hosting access logs must
also redact it. No provider-supported alternative was confirmed for this
project; do not replace it with an assumed callback header.

Supabase migration files and schema references are historical/unselected
scaffolding; the old Supabase STK Push and callback endpoints are disabled, and
the previous callback implementation is preserved under `supabase/legacy/` as
an archive only. Supabase Auth and payments are not active application
providers. The selected authentication is Express-managed with scrypt password
hashes and SHA-256-hashed random bearer sessions, stored and validated in
SQLite. Source changes cannot deactivate a remotely deployed function or remove
Safaricom callback registrations; verify and decommission those externally
before declaring the legacy callback inactive.
[Neon-Migration-Plan.md](./Neon-Migration-Plan.md) and
[Neon-Schema-Mapping.md](./Neon-Schema-Mapping.md) for the approved future
PostgreSQL design and open decisions. `npm run db:pg:migrate` is a separate,
explicit command; do not run it against production or a real Neon database in
Phase A.

Daraja live payments are disabled for this phase. Keep all Daraja credentials
and callback secrets empty and never put them in the frontend. The Neon
migration foundation does not initiate STK Push requests or contact Safaricom.

Support tickets can be submitted and tracked any time from **24/7 Support** in
the app. Tickets are persisted before SMTP is attempted, so missing or failed
email configuration does not lose a ticket. Configure the SMTP settings and
`SUPPORT_EMAIL` to deliver notifications.

## Testing

```bash
npm test                    # node:test auto-discovers SQLite and migration-foundation tests
node e2e-checklist.mjs      # Playwright browser E2E (needs dev servers running)
npm run lint                # oxlint — 0 errors
npx tsc -b && npm run build # type-check + production bundle
```

PostgreSQL integration tests run only when `POSTGRES_TEST_DATABASE_URL` is
explicitly provided for a disposable database. They are skipped otherwise.

### Conversational reporting, voice and receipts (draft extension)

Supported read-only shortcut questions include `Sales today`, `Nimeuza ngapi leo`,
`Faida mwezi huu`, `Expenses last 7 days`, `Top products last 30 days`,
`Restock suggestions`, `Sales forecast`, `How long is the free trial?` and
`How do I add a product?`. A period-free financial question asks for a date range;
reply `today`, `yesterday`, `last 7 days`, `last 30 days` or `this month`.
These supported shortcuts are calculated locally, without calling the AI model.
Reports use the business timezone and current branch selection (or all branches),
with tenant and role validation on the server. Confirm the production MariaDB
session and stored sale timestamps are UTC before using calendar reporting.
Completed sales only; profit excludes recorded sales tax, unlike the current
Reports page, and is an estimate based on recorded expenses and historical
item costs. The forecast is a 14-complete-day daily average projected over seven
days, not a trained forecasting model. Restock suggestions only restore the
configured minimum and never place orders. This is not a full accounting report.

Owners/admins/managers/accountants can view financial insights; inventory managers
can view catalogue/stock information but not financial insights. Accountants
cannot propose or confirm catalogue mutations. The existing active trial or
subscription gate still applies. New registrations retain exactly seven days.

Optional browser speech recognition uses English (Kenya) or Kiswahili and fills
the editable message only. Support depends on browser/device and speech service;
voice audio may be processed by that service. Dictation never submits a request
or confirms an operation automatically. Use text input if unsupported.

Receipt scan accepts only JPEG/PNG up to 2 MB, with bounded dimensions and one
local OCR task at a time. It is disabled until `ASSISTANT_OCR_ENABLED=1` is set
on a host with a trusted, patched Tesseract installation and English data.
Production refuses to execute OCR without `ASSISTANT_OCR_ISOLATION=bwrap`.
This mode requires a patched Linux host with `/usr/bin/bwrap`,
`/usr/bin/prlimit` and `/usr/bin/tesseract`. It launches a resource-bounded,
networkless namespace, with a read-only system runtime and temporary scratch
space, not the app directory or account home. No unrestricted fallback is
allowed if the host blocks namespaces. Before enabling, test with a synthetic
receipt and verify the namespace restrictions on a staging host; confirm that
the reverse proxy permits the bounded upload. Shared cPanel hosting may not
support namespaces; keep OCR disabled in that case. No external OCR provider or
receipt storage is used. Scanned text is editable; redact private details before
sending it to the configured AI provider. Scanning never creates sales, expenses
or purchases. The product assistant can propose catalogue changes from reviewed
text only, following the original confirmation workflow. Manually paste text if
OCR is unavailable. Actual invoice parsing and purchase posting are not included.

Offline verification: `node --test tests/assistant-insights.test.mjs tests/assistant-ocr.test.mjs tests/assistant-evaluation.test.mjs tests/assistant-language.test.mjs`.
Browser verification: install Chromium with `npx playwright install chromium` and
run `node --test tests/assistant-widget.browser.test.mjs tests/menu-interaction.browser.test.mjs`.
An existing compatible Chromium binary can be selected with
`PLAYWRIGHT_CHROMIUM_EXECUTABLE`. Tests exercise desktop and mobile layouts,
mocked dictation (English and Kiswahili) and receipt preview; physical microphone
recognition still needs device testing.

To run the reporting assertions using a disposable MariaDB connection, create an
empty test database named `hela_test_reports` (or a cPanel-prefixed equivalent),
with a dedicated test user permitted to create temporary tables. Set
`ASSISTANT_REPORT_TEST_DATABASE`, `ASSISTANT_REPORT_TEST_USER` and
`ASSISTANT_REPORT_TEST_PASSWORD` privately, with optional
`ASSISTANT_REPORT_TEST_HOST` and `ASSISTANT_REPORT_TEST_PORT`, then run
`node --env-file-if-exists=.env.test --test tests/assistant-insights.test.mjs`.
The test creates connection-local synthetic tables; never use live credentials.
The fixtures do not exercise all production migrations or constraints. Confirm
the deployed MariaDB 10.11.x version, migration compatibility and UTC sale
timestamps before treating Nairobi-day reports as production-verified.

The held-out synthetic evaluation set contains 16 cases. To test the actual
configured provider, explicitly run `node --env-file-if-exists=.env scripts/evaluate-assistant.mjs --run-provider`;
this may incur provider charges. The script sends synthetic requests only and
reports pass/fail without opening a database. For an explicit Groq free-plan
evaluation and cPanel staging workflow, see [Groq and cPanel setup](./Groq-cPanel-Setup.md).
Prompt examples are not trained model
weights. The source-only assistant API harness and SQLite fixture suite pass locally; a real MariaDB deployment, actual provider accuracy and browser device support still require verification. Run the full MariaDB integration and browser suites before deployment.

### HELATRAK product roadmap
The intended public domain is **helatrak.co.ke** (payment confirmed; registrar activation and deployment pending verification). See [Product roadmap and release gates](Product-Roadmap.md) for the current draft, offline cash recovery limits and outstanding integration work.
