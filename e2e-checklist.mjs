// Full production-checklist E2E: landing → signup → business registration →
// dashboard → POS → transfers → reports → subscription → sign-out → 401 guard.
import { chromium } from 'playwright'

const BASE = 'http://localhost:5173'
const results = []
let failed = false

function ok(name, cond, extra = '') {
  results.push(`${cond ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`)
  if (!cond) failed = true
}

const EMAIL = `e2e-${Date.now()}@example.com`
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const consoleErrors = []
page.on('console', (m) => {
  if (m.type() !== 'error') return
  const t = m.text()
  // Expected: the auth-guard test intentionally triggers 401s (browser logs them).
  if (/status of 401 \(Unauthorized\)/.test(t)) return
  consoleErrors.push(t)
})
page.on('pageerror', (e) => consoleErrors.push('PAGEERROR: ' + e.message))

try {
  // ── Landing ──
  await page.goto(BASE + '/', { waitUntil: 'networkidle' })
  ok('Landing loads', await page.locator('text=HESABU HELA').first().isVisible())
  ok('Landing CTA → signup', await page.locator('button:has-text("Start your 30-day free trial")').first().isVisible())

  // ── Sign-up / business registration ──
  await page.goto(BASE + '/signup', { waitUntil: 'networkidle' })
  ok('Sign-up form renders', await page.locator('input[name="businessName"]').isVisible())
  await page.fill('input[name="businessName"]', 'E2E Retail Ltd')
  await page.fill('input[name="ownerName"]', 'E2E Owner')
  await page.fill('input[name="email"]', EMAIL)
  await page.fill('input[name="phone"]', '0712999888')
  await page.fill('input[name="password"]', 'Sup3rSecret!')
  await page.click('button[type="submit"]')
  await page.waitForURL('**/app', { timeout: 15000 })
  await page.waitForTimeout(1200)
  ok('Registered → dashboard', true)
  ok('Greeting shows business name', await page.locator('text=E2E Retail Ltd').first().isVisible())

  // ── Tenant isolation in the browser: fresh dashboard is empty, no demo data ──
  const revenueText = await page.locator('div.rounded-2xl').filter({ hasText: 'Revenue (period)' }).first().innerText().catch(() => '')
  ok('New business shows zero revenue (no demo data)', revenueText.includes('KES 0'), revenueText.replace(/\n/g, ' '))

  // ── Products: create one with stock, then sell it via POS ──
  await page.click('a[href="/app/products"]')
  await page.waitForURL('**/app/products')
  await page.click('button:has-text("Add product")')
  await page.fill('label:has-text("Product name") input', 'E2E Widget')
  await page.fill('label:has-text("SKU") input', 'E2E-W-01')
  await page.fill('label:has-text("Cost price") input', '150')
  await page.fill('label:has-text("Selling price") input', '250')
  await page.click('button:has-text("Create product")')
  await page.waitForTimeout(800)
  ok('Product created', await page.locator('text=E2E Widget').first().isVisible())

  // Give it stock (server-side ledger)
  await page.click('a[href="/app/adjustments"]')
  await page.waitForURL('**/app/adjustments')
  await page.locator('label:has-text("Product") select').selectOption({ index: 1 })
  await page.locator('label:has-text("Movement type") select').selectOption('received')
  await page.fill('label:has-text("Quantity") input', '20')
  await page.click('button:has-text("Record stock movement")')
  await page.waitForTimeout(800)
  const stockToast = await page.locator('text=Stock updated').first().isVisible()
  ok('Stock received via ledger', stockToast)

  // ── POS: server-validated checkout ──
  await page.click('a[href="/app/pos"]')
  await page.waitForURL('**/app/pos')
  await page.fill('input[placeholder^="Search products"]', 'E2E Widget')
  await page.waitForTimeout(500)
  await page.click('button:has-text("E2E Widget")')
  await page.waitForTimeout(300)
  await page.click('button:has-text("Cash")')
  await page.fill('input[placeholder="Amount received (KES)"]', '250')
  await page.click('button:has-text("Complete sale")')
  await page.waitForTimeout(1200)
  ok('POS checkout completes', await page.locator('text=Sale completed').first().isVisible().catch(() => false))

  // ── Second branch via Branches page → Transfers ──
  await page.click('a[href="/app/branches"]')
  await page.waitForURL('**/app/branches')
  await page.click('button:has-text("Add branch")')
  await page.waitForTimeout(400)
  await page.locator('label:has-text("Branch name") input').fill('E2E Branch Two')
  await page.locator('button:has-text("Save")').click()
  try {
    // Card heading (NOT the topbar <option>, which is invisible)
    await page.locator('h3:has-text("E2E Branch Two")').waitFor({ timeout: 8000 })
    ok('Second branch added', true)
  } catch {
    ok('Second branch added', false)
  }

  await page.click('a[href="/app/transfers"]')
  await page.waitForURL('**/app/transfers')
  await page.locator('div.p-5 select').nth(2).waitFor({ timeout: 10000 })
  await page.waitForFunction(() => {
    const s = document.querySelectorAll('div.p-5 select')
    return s.length >= 3 && s[0].options.length > 1 && s[2].options.length >= 3
  }, null, { timeout: 10000 })
  ok('Transfers page renders', await page.locator('text=New transfer').isVisible())
  const selects = page.locator('div.p-5 select')
  await selects.nth(0).selectOption({ index: 1 }) // product
  await selects.nth(1).selectOption({ index: 1 }) // from branch
  await selects.nth(2).selectOption({ index: 2 }) // to branch (second)
  await page.fill('input[type="number"]', '5')
  await page.click('button:has-text("Transfer stock")')
  await page.waitForTimeout(900)
  ok('Transfer executed', await page.locator('td:has-text("E2E Widget")').first().isVisible().catch(() => false))

  // ── Reports branch filter ──
  await page.click('a[href="/app/reports"]')
  await page.waitForURL('**/app/reports')
  await page.locator('text=Profit & Loss').first().waitFor({ timeout: 10000 })
  const branchSelect = page.locator('label:has-text("Branch") select')
  ok('Reports branch filter exists', await branchSelect.isVisible())
  const opts = await branchSelect.locator('option').allInnerTexts()
  ok('Branch options present', opts.length >= 3, opts.join(' | ')) // All + 2 branches
  await branchSelect.selectOption({ index: 1 })
  await page.waitForTimeout(800)

  // ── Subscription: trial + pay flow (dev simulator) ──
  await page.click('a[href="/app/subscription"]')
  await page.waitForURL('**/app/subscription')
  await page.locator('text=Pay with M-Pesa').first().waitFor({ timeout: 10000 })
  ok('Trial badge shows', await page.locator('text=Trial').first().isVisible().catch(() => false))
  ok('M-Pesa pay button exists', await page.locator('button:has-text("with M-Pesa")').first().isVisible().catch(() => false))

  // ── Sign out → auth guard: app requires sign-in now (DEMO_ACCESS=0) ──
  await page.click('button[aria-haspopup="menu"]')
  await page.click('button:has-text("Sign out")')
  await page.waitForTimeout(800)
  ok('Signed out → leaves /app', !page.url().includes('/app'), page.url())
  await page.goto(BASE + '/app', { waitUntil: 'networkidle' })
  await page.waitForTimeout(1200)
  ok('Unauthenticated /app redirects to /signin', page.url().includes('/signin'), page.url())

  // ── Sign-in with the registered account works ──
  await page.fill('input[name="email"]', EMAIL)
  await page.fill('input[name="password"]', 'Sup3rSecret!')
  await page.click('button[type="submit"]')
  await page.waitForURL('**/app', { timeout: 15000 })
  await page.waitForTimeout(800)
  ok('Sign-in restores session', await page.locator('text=E2E Retail Ltd').first().isVisible())

  ok('No console errors', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

  await page.screenshot({ path: '/home/user/checklist-e2e-final.png', fullPage: true })
} catch (err) {
  failed = true
  results.push('❌ CRASH: ' + err.message)
  try { await page.screenshot({ path: '/home/user/checklist-e2e-crash.png', fullPage: true }) } catch {}
}

console.log('\n=== CHECKLIST E2E ===')
for (const r of results) console.log(r)
console.log('================================\n')
await browser.close()
process.exit(failed ? 1 : 0)
