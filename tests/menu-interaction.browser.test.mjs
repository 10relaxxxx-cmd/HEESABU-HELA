import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'

test('popover supports desktop hover, keyboard dismissal, and mobile tap', { timeout: 60000 }, async (t) => {
  const server = await createServer({
    configFile: path.resolve('vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0 },
  })
  await server.listen()
  const address = server.httpServer?.address()
  assert.ok(address && typeof address !== 'string')
  const baseUrl = `http://127.0.0.1:${address.port}`

  let browser
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) })
  } catch (error) {
    await server.close()
    t.skip(`Playwright browser unavailable: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  t.after(async () => {
    await browser?.close()
    await server.close()
  })

  const desktop = await browser.newPage()
  await desktop.goto(`${baseUrl}/tests/fixtures/hover-menu.html`)
  const trigger = desktop.getByRole('button', { name: 'Account menu' })
  const menu = desktop.getByRole('menu', { name: 'Account options' })
  const settings = desktop.getByRole('menuitem', { name: 'Settings' })
  const notificationsTrigger = desktop.getByRole('button', { name: 'Notifications' })

  await trigger.hover()
  await assertEventuallyVisible(menu)
  await settings.hover()
  await desktop.waitForTimeout(220)
  assert.equal(await menu.isVisible(), true, 'moving into menu content keeps the menu open')
  await notificationsTrigger.hover()
  await assertEventuallyVisible(desktop.getByRole('dialog', { name: 'Notifications' }))
  await desktop.waitForTimeout(220)
  assert.equal(await menu.count(), 0, 'switching popovers closes the prior one without a stale timer closing the new one')

  await desktop.mouse.move(400, 400)
  await desktop.waitForTimeout(220)
  assert.equal(await desktop.getByRole('dialog', { name: 'Notifications' }).count(), 0, 'leaving the combined trigger and menu closes it')

  await trigger.focus()
  await trigger.press('Enter')
  await assertEventuallyVisible(menu)
  await trigger.hover()
  await desktop.mouse.move(400, 400)
  await desktop.waitForTimeout(220)
  assert.equal(await menu.count(), 0, 'pointer exit closes an open menu even while its trigger retains focus')

  await trigger.focus()
  await trigger.press('ArrowDown')
  await assertEventuallyVisible(menu)
  await desktop.waitForFunction(() => document.activeElement?.textContent === 'Settings')
  await desktop.keyboard.press('Escape')
  assert.equal(await menu.count(), 0, 'Escape closes the menu')
  assert.equal(await trigger.evaluate((element) => element === document.activeElement), true, 'Escape restores trigger focus')

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await mobile.goto(`${baseUrl}/tests/fixtures/hover-menu.html`)
  const mobileTrigger = mobile.getByRole('button', { name: 'Account menu' })
  await mobileTrigger.tap()
  assert.equal(await mobile.getByRole('menu', { name: 'Account options' }).isVisible(), true, 'touch tap toggles the menu')
  await mobile.getByRole('menuitem', { name: 'Settings' }).tap()
  assert.equal(await mobile.getByRole('menu').count(), 0, 'selecting an item closes the menu')
  await mobileTrigger.tap()
  await mobile.touchscreen.tap(320, 320)
  assert.equal(await mobile.getByRole('menu').count(), 0, 'outside tap dismisses the menu')

  const landing = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await landing.route('**/api/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: route.request().url().endsWith('/api/plans') ? '[]' : '{"businesses":0,"branches":0}',
  }))
  await landing.goto(`${baseUrl}/tests/fixtures/landing-nav.html`)
  const landingMenuTrigger = landing.getByRole('button', { name: 'Open menu' })
  await landingMenuTrigger.tap()
  assert.equal(await landing.getByRole('navigation', { name: 'Mobile main navigation' }).count(), 1, 'mobile main navigation opens on tap')
  await landing.keyboard.press('Escape')
  assert.equal(await landing.getByRole('navigation', { name: 'Mobile main navigation' }).count(), 0, 'Escape closes mobile navigation')
  assert.equal(await landingMenuTrigger.evaluate((element) => element === document.activeElement), true, 'Escape restores focus to the navigation toggle')

  await desktop.close()
  await mobile.close()
  await landing.close()
})

async function assertEventuallyVisible(locator) {
  await locator.waitFor({ state: 'visible', timeout: 2000 })
}
