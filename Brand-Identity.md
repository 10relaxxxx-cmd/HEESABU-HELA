# HELATRAK brand identity

Owner-selected name: **HELATRAK**.
Intended public domain: **helatrak.co.ke**, order paid; registrar activation, DNS and HTTPS remain pending verification.
Developer: Vick Builds. Tagline: **Sell. Track. Grow.**

## Brand direction
- Forest green #063e28, emerald #087746, mint accents and neutral ink #101828.
- Keep a clear high-contrast H monogram for navigation and small icons; clean two-tone HELA/TRAK wordmark.
- Customer-facing application, login, footer, assistant, verification/support email display names, app manifest and offline fallback use HELATRAK.
- Seven-day trial, feature gates and the existing repository remain unchanged.

## Release safety
- Preserve existing accounts, pending sales and historical audit data. The local SQLite database is migrated safely to the HELATRAK filename on startup. HostPinnacle's established MariaDB database name and application-specific identifiers remain compatibility exceptions until an explicitly approved migration.
- The owner purchased the domain through HostPinnacle and payment is confirmed. Activate and verify the domain before configuring DNS, CORS, Google OAuth or deployment. Existing SMTP settings can be retained if the mailbox is authorized.
- No live payments or unverified feature claims. Complete the existing release gates and review stacked PRs before production.
