# HELATRAK brand identity

Owner-selected name: **HELATRAK** (without C); previously HESABU HELA.
Intended public domain: **helatrak.co.ke**, availability reported by owner; registration not confirmed.
Developer: Vick Builds. Tagline: **Sell. Track. Grow.**

## Brand direction
- Forest green #063e28, emerald #087746, mint accents and neutral ink #101828.
- Keep a clear high-contrast H monogram for navigation and small icons; clean two-tone HELA/TRAK wordmark.
- Customer-facing application, login, footer, assistant, verification/support email display names, app manifest and offline fallback use HELATRAK.
- Seven-day trial, feature gates and the existing repository remain unchanged.

## Release safety
- Preserve database names and migration checksums, cookie/token/storage namespaces, existing API health service identifier, provider structured-output schema name and other technical compatibility identifiers. Existing accounts, pending sales and historical audit data are not renamed.
- No domain registration, DNS, CORS allowlist, Google OAuth redirect, SMTP configuration or deployment change was made. Update these once the actual domain is verified and owner authorises the deployment.
- No live payments or unverified feature claims. Complete the existing release gates and review stacked PRs before production.
