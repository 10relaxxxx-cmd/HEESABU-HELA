# HELATRAK — brand and UI/UX review

## Brand direction
- Name: HELATRAK. Public domain helatrak.co.ke.
- Symbol: H/check-mark monogram, forest green #063e28, mint accent.
- Primary action color #087746, light green surfaces, neutral ink #101828.
- Logo is original AI-generated concept art, optimized as 256px and 512px PNG assets. It is used by the landing page, sign-in/register, sidebar and browser favicon. The generated shop photograph is an illustrative marketing asset, not a customer endorsement.
- Brand approval and trademark clearance remain with the owner.

## Findings and changes
- Missing logo/favicon and two marketing image references: repaired using bundled optimized assets; replaced the repeated missing photo with a compact feature panel.
- Landing page: clear retail-oriented headline, prominent 7-day trial and pricing, visible imagery; removed unsupported split-payment/PWA and post-trial access claims.
- Dashboard: readable two-column phone metrics, wrapping labels, retry state instead of falsely showing zero values after a failed request.
- Navigation: role-gated catalogue search routes to /app/products and follows query changes; sticky independently scrolling desktop sidebar; mobile branch selector outside POS.
- Trial indicator uses actual recorded start/end dates (including legacy trials), not an assumed thirty-day duration.
- POS: accessible labels, larger quantity controls, product load error/retry, clear search-empty state, mobile cart shortcut and visible total, separate AI launcher.
- Branch switching from POS is disabled in the header to avoid accidentally moving an in-progress cart between branches; change branch from Overview. Backend branch stock and authorization are unchanged.
- Darker primary colors and reduced-motion support.

## Verification and remaining work
- Chromium desktop 1440x900 and mobile 390x844 with synthetic API data: landing images, dashboard, catalogue search and repeat search, trial progress, cart changes and review shortcut verified.
- Existing assistant and hover/mobile navigation browser checks passed; build passed with existing large-bundle warning.
- No live site, customer data, checkout posting, migrations, payments, or AI-provider calls involved.
- Follow-up: validate physical devices and keyboard/screen-reader accessibility, inspect remaining inventory, reports, subscription and settings screens, optimize route-level code splitting, do full staging checkout/branch-stock test and obtain owner approval.
- This branch builds on pending release-verification PR #3. It is not a substitute for the outstanding Groq, MariaDB and OCR release gates.

## Owner rebrand — 28 December 2026
The brand is now **HELATRAK** (exact spelling). The intended domain is helatrak.co.ke, payment confirmed; domain activation pending. Preserve the forest/emerald palette, original application flows, seven-day trial and database compatibility. Original UI/UX work preceded final naming; the latest brand assets are used throughout.
