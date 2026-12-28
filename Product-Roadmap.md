# HELATRAK — release roadmap
Product name HELATRAK, intended public domain helatrak.co.ke, developed by Vick Builds. Seven-day trial. Domain order paid; registrar activation, DNS and HTTPS remain pending verification. This rebrand supersedes the former HESABU HELA display name.

## This draft adds
- Public web manifest and offline navigation fallback; no offline authentication or authenticated API cache.
- IndexedDB recovery of one immutable walk-in cash intent per business, signed-in user and branch. Save before sending; explicit reconciliation after reconnect and fresh server authentication. Retain record on timeout, changed pricing, insufficient stock and other failure; no unverified sales receipts. Existing open page can capture one intent for up to 30 minutes while offline; this is NOT a full offline POS. Do not clear browser/site data when a cash intent remains unresolved. Reopen online as original user and branch to reconcile.
- MariaDB branch-specific catalogue/stock inspection and transactional negative branch-stock guard (unless intentional negative stock setting applies). Duplicate product lines checked cumulatively. Reconcile unallocated legacy stock against physical branch counts before enabling rollout; missing branch balance reads as zero. SQLite development adapter supports branch-specific catalogue reads, but strict movement guard is MariaDB only.
- Authentication bootstrap identifies actual signed-in member, not owner.
- Commercial sales statements: existing posted sale and printable balance; not a fiscal/tax invoice or an independent invoice lifecycle.
- Customer purchase history lookup. New onboarding categories for liquor, repair, wholesale and mobile/electronics; workflows are not yet implemented.
- M-Pesa checkout explicitly labels manual reference entry, not live payment verification.

## Release gates still outstanding
1. Merge/review PRs in dependency order (3, 4, this draft); no production deployment until all gates pass.
2. Actual Groq key configured privately in cPanel, run 16 synthetic cases per Groq-cPanel-Setup.md. Test real microphone and device permissions on desktop and mobile. Keep OCR disabled until host can enforce process isolation and resource limits; no production receipt data in testing.
3. Disposable MariaDB matching HostPinnacle version: schema migrations, UTC, reconciliation, role/tenant tests, branch stock and duplicate checkout; backup and verify restoration before production. No production migration from this draft.
4. Full offline POS: multiple outbox items, restricted local catalogue snapshot, secure shared-device lock, conflict review/reconciliation workflow, device loss, restart/recovery and expiry handling, offline audit and branch inventory reconciliation. Current one-item recovery has no discard button by design; owner must inspect unresolved cases before resubmitting or clearing data.
5. Daraja: sandbox checkout-specific transactions and idempotency, independent server verification, merchant credentials scoped per tenant, payment linkage and callback authenticity. Do not reuse subscription settlement or mark payment successful offline. No live API activation in this draft.
6. Independent invoices: numbering, customer details, drafts, due dates, payment allocations, void/credit notes and applicable fiscal requirements; sales statement is not a substitute.
7. Industry modules: common product and movement ledger, retail/wholesale price tiers and UOM; liquor cases/bottles; batch/expiry pharmacy stock and regulated workflow review; repair jobs and parts; mobile/electronics serial/IMEI and warranty.
8. HR: attendance, shifts, permissions and audit. CRM: customer segmentation, opt-in follow-ups and loyalty; purchase history now available.
9. Register selected domain, verify DNS/TLS, staging checks and owner-approved deployment through cPanel. Never commit credentials.

## Test status
Production build passes with an existing bundle size warning. Tests use mocked API and disposable/synthetic data only. Actual Groq, server OCR isolation, production MariaDB, payments and physical device tests require owner's deployment environment.
