# MariaDB and HostPinnacle operational preparation

## Status

SQLite is available only for local development and recovery. Production
startup requires MariaDB and fails closed if MariaDB configuration or
connectivity is unavailable. Express authentication, sessions, all converted
business API routes, and support-ticket persistence use MariaDB when
`DB_PROVIDER=mariadb`; unknown or unconverted API paths fail closed.

HostPinnacle phpMyAdmin reported `10.11.20-MariaDB-cll-lve`; cPanel confirmed creation of the fresh `silverbo_helatrak` database and a dedicated same-named user with scoped grants. The existing `silverbo_hesabuhela` and `silverbo_vickadmin` databases are preserved and prohibited as migration targets. The application connection, actual migrations and production deployment remain unverified.
Local tests use mocked database interfaces and do not establish MariaDB engine
compatibility. Earlier claims that an initial schema was tested on a disposable
engine were unsupported by the available evidence and are withdrawn. Do not run
production migrations until the complete migration set has passed isolated
MariaDB 10.11.20 tests and the owner separately approves initialization.

Production MariaDB registration now requires email OTP verification through
the configured SMTP mailbox. Google OAuth uses a verified Google identity
and HttpOnly session cookie when the protected Google OAuth settings and
callback are configured. SMS OTP and automatic M-Pesa payments remain disabled.

The asynchronous `mysql2/promise` database layer provides parameterized
selects/writes, transactions, safe identifier normalization, connection checks,
and pool shutdown. Express connects to it only when `DB_PROVIDER=mariadb`.
SQLite is not imported in this mode and there is no fallback. Demo seeding is
SQLite-development-only; fresh MariaDB registration uses plans from migration
004. Google accounts and OAuth state storage are introduced by migration 007.

## Intended hosting layout

- Public application: `https://helatrak.co.ke`, pending registrar activation and hosting setup.
- Express serves the built frontend and the same-origin `/api` routes. Build with `npm run build` into `dist/` and start with `npm run server`.
- Local development/recovery: persistent SQLite database and SQLite-managed
  WAL/SHM state.
- Intended production provider: HostPinnacle MariaDB
  `silverbo_helatrak`, selected by `DB_PROVIDER=mariadb`.
- The frontend uses relative `/api` requests. Point the application URL at Express; no build-time API URL is required.

## Runtime and hosting requirements

- Use Node.js 22.12 or later for the current Vite toolchain and the server's
  native `--env-file-if-exists` option. Verify the hosting Node version before
  creating an application.
- In the cPanel application environment set `NODE_ENV=production`,
  `DB_PROVIDER=mariadb`, and `AUTH_PROVIDER=express`. Set the MariaDB host,
  port, database, exact application user, and password in protected hosting
  settings; also configure the SMTP mailbox and a random `EMAIL_OTP_SECRET`.
  Do not deploy the example file as a secret source.
- Build the frontend with `npm run build`. Set `FRONTEND_DIST_DIR` to the absolute path of the HELATRAK build directory in the private application root. This explicitly overrides the legacy production default pointing at the existing Kinyua site. Let cPanel provide `PORT`.
- The `better-sqlite3` dependency is native. The Node version, operating
  system, architecture, and available prebuilt binary/build toolchain must be
  compatible. Do not remove it for a future MariaDB cutover; SQLite remains the
  rollback provider until a separately approved change.
- Configure the persistent Node application root, startup command, and
  `PORT` according to the host's supported Node application manager. The
  package startup command is `npm run server` (`node
  --env-file-if-exists=.env server/index.js`). The server binds to `0.0.0.0`,
  checks the MariaDB connection before accepting requests, and closes the
  MariaDB pool on `SIGINT`/`SIGTERM`.
- `/api/health` is a liveness response only; it does not prove that the
  database, email provider, or payment provider is ready.
- Do not run PostgreSQL or MariaDB migrations from application startup.
  MariaDB migrations must remain a separately reviewed, explicit operation.
  `npm run db:migrate:mariadb -- --confirm-production-migration` is the
  production-host-only initialization command; it does not start Express,
  initialize SQLite, or seed demo data.

## Guarded cPanel Terminal migration command

**Do not run this command from this workstation.** The CLI is pinned through
migration 008, but the complete migration set has not passed disposable
MariaDB 10.11.20 engine tests. Do not run the command until isolated engine
tests pass, the owner approves initialization, a verified backup and grants
are confirmed, and a reviewed release includes all migrations.
The command is schema-only; it does not import SQLite data or activate
MariaDB for the application.

Run it from the HostPinnacle cPanel Terminal on the hosting server, not from
the Windows development machine. `MYSQL_HOST=localhost` means the machine
where the command runs; from Windows it would point to Windows itself, not
HostPinnacle.

1. Change to the actual deployed application directory. The current CLI requires the complete pinned migration set 001–008:

   ```sh
   cd /home/<cpanel-user>/<application-directory>
   ```

2. Set the target connection environment for this Terminal session. Use the
   database username and password issued by HostPinnacle; do not put a password
   in shell history or the command line:

   ```sh
   export MYSQL_HOST=localhost
   export MYSQL_PORT=3306
   export MYSQL_DATABASE=silverbo_helatrak
   export MYSQL_USER=silverbo_helatrak
   read -r -s -p 'MariaDB password: ' MYSQL_PASSWORD
   printf '\n'
   export MYSQL_PASSWORD
   ```

   The account must have database-scoped permissions for the migration
   operations (including `SELECT`, `INSERT`, `UPDATE`, `CREATE`, `ALTER`,
   `INDEX`, and `TRIGGER`). Confirm the exact grants with HostPinnacle; do not
   use a global/root account.

   `MYSQL_SSL` is optional and defaults to `false`; set it to `true` only if
   HostPinnacle confirms the required TLS configuration. If TLS requires a
   custom CA, stop: the current configuration has no custom-CA setting.

3. Only after engine tests, a reviewed CLI release, a verified backup,
   approved maintenance window, and separate owner approval, invoke the
   explicit production confirmation flag:

   ```sh
   npm run db:migrate:mariadb -- --confirm-production-migration
   migration_status=$?
   unset MYSQL_PASSWORD
   if [ "$migration_status" -ne 0 ]; then
     echo "Migration stopped; do not retry until the reported issue is reviewed."
     exit "$migration_status"
   fi
   ```

The CLI fails closed unless the flag is the only argument, the configured
database and application user are exactly `silverbo_helatrak`, the host/port are exactly
`localhost:3306`, the connected `DATABASE()` and `CURRENT_USER()` identities match the approved database and user, and
the server reports MariaDB 10.11.20. It verifies identity on the same
connection that obtains the advisory lock and runs migrations. It accepts only
the exact 001–008 migration file set; a future migration file makes this
command stop until reviewed and updated. The existing runner performs checksum
checks and migration-2 preflights before recording or applying migration 002.
The pool is closed after success or failure; errors set a failing exit status.
The CLI never reads `DB_PROVIDER`, `AUTH_PROVIDER`, SQLite paths, or `.env`,
and never starts Express or demo seeding.

This command creates/applies schema only. It does not import SQLite records,
resolve existing conflicts, change the application provider, or make the API
MariaDB-ready. MariaDB DDL auto-commits; migration 001 can create the initial
schema before a migration-002 preflight blocks. Do not point it at a populated
or unrelated schema. Stop after any error; never drop/reset tables to retry.

## Read-only HostPinnacle connection verification

To confirm the deployed Node environment's database connection without
initializing or changing the database, run this command from the deployed
application directory in the HostPinnacle cPanel Terminal:

```sh
npm run db:verify:mariadb:readonly -- --confirm-hostpinnacle-readonly
```

Run it only where the protected `NODE_ENV`, `DB_PROVIDER`, and `MYSQL_*`
variables are available to the process. The verifier requires
`NODE_ENV=production`, `DB_PROVIDER=mariadb`, `MYSQL_HOST=localhost`,
`MYSQL_PORT=3306`, `MYSQL_DATABASE=silverbo_helatrak`,
`MYSQL_USER=silverbo_helatrak`, and a configured `MYSQL_PASSWORD`. It rejects
other targets before opening a connection.

The verifier uses the existing MariaDB pool and executes only
`SELECT VERSION()`, `SELECT DATABASE()`, `SELECT CURRENT_USER()`, and
`SHOW TABLES`. It confirms the MariaDB 10.11.20 version, database and
authenticated user, then reports the table names and count. It does not import
or invoke migration code, and closes the connection and pool on success or
failure. It emits no credentials. It is not a substitute for, or an invocation
of, the separately guarded migration CLI.

Do not run this command from the Windows development workstation:
`MYSQL_HOST=localhost` resolves to the machine where the command executes.
This command verifies connection identity only; it does not initialize the
database or change application configuration.

## Environment variable inventory

Configure values only in the relevant hosting secret/configuration store.
This table documents names and purposes, not values.

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Select development or production server behavior. |
| `PORT` | Port provided by the persistent Node host. |
| `FRONTEND_DIST_DIR` | Absolute path to the HELATRAK build directory for Express static serving. |
| `CORS_ORIGINS` | Exact comma-separated browser origins allowed by Express; production origins must use HTTPS. |
| `DB_PROVIDER` | Select `sqlite` for local development/recovery or `mariadb` for production. |
| `DB_PATH` | Local development/recovery SQLite path; production startup rejects SQLite before opening it. |
| `AUTH_PROVIDER` | Must be `express`; authentication is handled by Express with the selected database provider. |
| `SEED_DEMO` | Controls development demo data; do not enable demo seeding for production data. |
| `MYSQL_HOST` | MariaDB server host for runtime and migration CLI; use hosting provider settings, not local Windows `localhost` unless running on-host. |
| `MYSQL_PORT` | MariaDB TCP port; HostPinnacle target uses `3306`. |
| `MYSQL_DATABASE` | MariaDB schema; production target must exactly match `silverbo_helatrak` while the HostPinnacle compatibility identifier remains in use. |
| `MYSQL_USER` | MariaDB application account; use the dedicated target user. |
| `MYSQL_PASSWORD` | Secret for the MariaDB account; provide only through protected hosting environment settings. |
| `MYSQL_SSL` | MariaDB TLS selection; defaults to false. Verify host TLS and CA requirements before setting it true. |
| `SMTP_HOST` | SMTP server hostname; the configured HostPinnacle mailbox uses `mail.kinyua.co.ke`. |
| `SMTP_PORT` | SMTP port; use `465` for implicit TLS. |
| `SMTP_SECURE` | Set to `true` for implicit TLS on port 465. |
| `SMTP_USER` | SMTP mailbox username; use `biz@kinyua.co.ke` in protected settings. |
| `SMTP_PASS` | SMTP mailbox password; secret, required, and never committed. |
| `SMTP_FROM` | Sender address authorized for the mailbox; use `biz@kinyua.co.ke`. |
| `SUPPORT_EMAIL` | Support inbox for ticket notifications. |
| `EMAIL_OTP_SECRET` | Server-only HMAC key for email OTP hashes; production requires at least 32 characters. |
| `GOOGLE_CLIENT_ID` | OAuth 2.0 client ID; configure only in the protected server environment. |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 client secret; keep server-only and never commit it. |
| `GOOGLE_REDIRECT_URI` | Exact HTTPS callback URL ending in `/api/auth/google/callback`; register it in Google Cloud Console. |
| `DARAJA_ENV` | Existing payment environment selector; live production payments remain disabled. |
| `DARAJA_CONSUMER_KEY`, `DARAJA_CONSUMER_SECRET`, `DARAJA_SHORTCODE`, `DARAJA_PASSKEY` | Server-only Daraja settings; current flow is not the approved Buy Goods integration. |
| `DARAJA_CALLBACK_URL`, `DARAJA_CALLBACK_SECRET` | Server callback endpoint and verification secret; redact the secret query parameter in proxy/access logs. |
| `MPESA_SIM_DELAY_MS` | Development simulator delay only; not a production payment setting. |
| `DATABASE_URL`, `POSTGRES_POOL_MAX` | Separate PostgreSQL preparation settings; not part of the MariaDB or active SQLite application connection. |

The confirmed SMTP mailbox settings are `SMTP_HOST=mail.kinyua.co.ke`,
`SMTP_PORT=465`, `SMTP_SECURE=true`, and `SMTP_USER`/`SMTP_FROM` set to
`biz@kinyua.co.ke`. Set `SMTP_PASS` only in the protected HostPinnacle
environment. MariaDB startup validates the complete SMTP configuration and
`EMAIL_OTP_SECRET`. Email OTPs remain six digits, HMAC-protected, valid for ten
minutes, limited to five verification attempts, and subject to a one-minute
resend interval. A delivery failure leaves registration pending and does not
issue a session. Mocked SMTP tests do not establish actual mailbox delivery;
no live SMTP test has been performed.

Google registration requires the user to provide business and owner details,
then Google supplies the verified identity; it does not send an additional
email OTP. Google login is matched by Google's stable `sub` claim. Existing
email/password accounts are never automatically linked by email match. Linking
an identity requires an authenticated application session followed by a
successful Google OAuth flow. Configure the OAuth consent screen and OAuth 2.0
Web client in Google Cloud Console, allow the product domains as authorized
origins, and register the exact `GOOGLE_REDIRECT_URI`. OAuth is not enabled
until those settings are installed in the protected environment and migration
007 has been applied through the separately approved migration process.

Never put database, email, or Daraja secrets in `VITE_*` variables, source
control, build artifacts, or logs. `MYSQL_PASSWORD` and `SMTP_PASS` in
`.env.example` are empty placeholders. Generate `EMAIL_OTP_SECRET` from a
cryptographically secure random source and keep it only in the hosting secret
store. SMTP delivery uses authenticated implicit TLS on port 465 and logs only
sanitized error codes; no live mailbox delivery has been verified.

## Financial decimal behavior

The MariaDB business adapter parses `DECIMAL(38,12)` values into signed
fixed-point `BigInt` coefficients. It uses 12 fractional places throughout
prices, money, tax, credit, stock, and quantities. Multiplication and division
round half away from zero at the 12th decimal place; tax is calculated and
rounded per sale line. Order-level discounts remain proportionally allocated,
with any final rounding remainder assigned to the final line, preserving the
requested discount total. Credit and payment reconciliation now uses exact
decimal equality rather than floating-point epsilon tolerances.

Existing API response fields remain JSON numbers to preserve the current
contract. The adapter rejects values whose canonical JavaScript number text
cannot round-trip to the fixed-point value. Consumers still receive IEEE-754
numbers, so exact client-side decimal arithmetic is not guaranteed; migrating
those fields to decimal strings or minor units would be a separate API change.
This removes JavaScript binary-float arithmetic from MariaDB financial
mutations and reports, but can change results at sub-cent boundaries compared
with the former `Number` calculations. Review that behavior against business
policy and test it on a disposable MariaDB engine before production use.

## DNS, HTTPS, and CORS

1. Once the domain is active, map `helatrak.co.ke` to the persistent Node application through the hosting panel after approval.
2. Terminate HTTPS for the domain and verify certificate renewal.
3. Set `CORS_ORIGINS=https://helatrak.co.ke` for the approved production application. For staging, use its exact HTTPS origin instead. If enabling Google sign-in, configure and register `https://helatrak.co.ke/api/auth/google/callback`.
4. Configure the reverse proxy to preserve the API prefix and redact callback
   query parameters containing `secret`.
5. Keep authentication enforcement in Express. CORS is a browser policy, not
   an authentication or tenant-isolation control.

No DNS, TLS, reverse-proxy, or host setting has been changed or tested here.

## SQLite persistence and backup

- Keep the complete configured SQLite data directory on durable storage. Do
  not put it on an ephemeral deployment filesystem.
- SQLite runs in WAL mode. The database, `-wal`, and `-shm` files are managed
  together by SQLite; never manually delete or copy sidecars while the
  application is running.
- Use SQLite's supported online backup API for backups. Verify the resulting
  backup by opening a separate copy read-only and running integrity and
  foreign-key checks. Do not treat an uncoordinated copy of the main file as a
  consistent backup.
- Retain encrypted, access-controlled, off-host backups with tested restore
  procedures and documented recovery-point/recovery-time targets.
- No production backup or restore has been performed or verified.

## Future MariaDB prerequisite checklist

- Confirm MariaDB 10.11 version, database grants, TLS/CA requirements, maximum
  connections, storage limits, backup/restore support, and maintenance window
  directly with the host without using the portfolio database.
- Keep `mysql2` as a runtime dependency for the guarded migration CLI and
  asynchronous database foundation.
- Audit any future jobs or API additions to ensure they use the asynchronous
  MariaDB repository and retain tenant scoping.
- Implement and test a standalone import/reconciliation CLI. The guarded
  schema migration CLI exists, but no record importer exists.
- Test migrations 001–008 on disposable MariaDB 10.11, including preflight blocking,
  restart after each DDL boundary, trigger behavior, same-tenant success,
  cross-tenant rejection, membership/session/support relationships, and nullable
  `SET NULL`/cascade semantics.
- Verify migration 004 plan seeding, migration 006 OTP columns, and migration 007 Google OAuth schema on disposable
  MariaDB 10.11 and confirm a
  fresh registration can resolve the selected plan after all migrations.
- Review the documented DECIMAL(38,12) fixed-point strategy and approve its
  half-away-from-zero rounding at scale 12 before financial deployment.
- Implement a manual-only SQLite snapshot importer and exact reconciliation
  tool. Verify source and target identity, row counts, business-level totals,
  balances, stock ledgers, payment history, support events, and audit history.
- Test backup, restore, rollback, concurrent transactions, connection-pool
  limits, monitoring, and session continuity on disposable environments.

## Rollback limitations

Before any hypothetical cutover, retain a verified SQLite snapshot and the
matching application release. If MariaDB receives writes after cutover, simply
switching `DB_PROVIDER` back to SQLite would lose those transactions. Stop
writes, export and reconcile every post-cutover transaction and related
inventory/credit/payment/audit effect, then restore or replay only through an
approved, tested procedure. No lossless reverse migration is currently
implemented or verified; a rollback may require a controlled maintenance
window and owner-approved reconciliation.
