import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'

test('assistant widget reviews changes, supports editing/removal, confirms and cancels accessibly', { timeout: 60000 }, async (t) => {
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
  } catch (cause) {
    await server.close()
    t.skip(`Playwright browser unavailable: ${cause instanceof Error ? cause.message : String(cause)}`)
    return
  }
  t.after(async () => {
    await browser?.close()
    await server.close()
  })

  const page = await browser.newPage()
  const confirmations = []
  const cancellations = []
  let proposalCount = 0
  await page.route('**/api/assistant/propose', async (route) => {
    proposalCount += 1
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'proposal',
        operationId: `11111111-1111-4111-8111-11111111111${proposalCount}`,
        reply: 'Review these products before saving.',
        actions: [
          {
            id: 'row-1', type: 'create_product', name: 'Milk 500ml', sku: 'SKU-MILK',
            barcode: null, categoryName: null, costPrice: 40, sellingPrice: 55,
            openingQuantity: 12, unit: 'pcs', branchName: null, errors: [], warnings: [],
          },
          {
            id: 'row-2', type: 'create_product', name: 'Remove Me', sku: 'SKU-REMOVE',
            barcode: null, categoryName: null, costPrice: 2, sellingPrice: 3,
            openingQuantity: null, unit: 'pcs', branchName: null, errors: [], warnings: [],
          },
        ],
      }),
    })
  })
  await page.route('**/api/assistant/confirm', async (route) => {
    confirmations.push(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'result',
        operationId: '11111111-1111-4111-8111-111111111111',
        reply: '1 change completed, 1 removed before confirmation.',
        results: [{ id: 'row-1', status: 'created', name: 'Milk 500ml', sku: 'SKU-MILK' }],
      }),
    })
  })
  await page.route('**/api/assistant/cancel', async (route) => {
    cancellations.push(JSON.parse(route.request().postData() ?? '{}'))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ kind: 'cancelled', operationId: '11111111-1111-4111-8111-111111111112' }),
    })
  })

  await page.goto(`${baseUrl}/tests/fixtures/assistant-widget.html`)
  const launcher = page.getByRole('button', { name: 'Open AI Product Assistant' })
  await launcher.click()
  const dialog = page.getByRole('dialog', { name: 'HESABU HELA AI Product Assistant' })
  await dialog.waitFor({ state: 'visible' })
  await dialog.getByLabel('Message the assistant').fill('Add milk 500ml at cost 40 and selling 55')
  await dialog.getByLabel('Send message').click()
  await page.getByRole('heading', { name: 'Review before saving' }).waitFor()
  assert.equal(await dialog.getByRole('table').count(), 1, 'proposed products are reviewed in a table')
  assert.equal(confirmations.length, 0, 'proposal must not save before explicit confirmation')

  await dialog.getByLabel('Selling price (KES)').first().fill('62')
  await dialog.getByRole('button', { name: 'Remove Remove Me' }).click()
  await dialog.getByRole('button', { name: 'Confirm and save 1' }).click()
  await page.getByText('1 change completed, 1 removed before confirmation.').waitFor()
  assert.equal(confirmations.length, 1)
  assert.equal(confirmations[0].confirmed, true)
  assert.equal(confirmations[0].actions.length, 1)
  assert.equal(confirmations[0].actions[0].sellingPrice, '62')

  await dialog.getByLabel('Message the assistant').fill('Create another product')
  await dialog.getByLabel('Send message').click()
  await page.getByRole('heading', { name: 'Review before saving' }).waitFor()
  await dialog.getByRole('button', { name: 'Cancel all' }).click()
  await page.getByText('Cancelled. No changes were saved.').waitFor()
  assert.equal(cancellations.length, 1)

  await page.keyboard.press('Escape')
  assert.equal(await dialog.count(), 0)
  assert.equal(await launcher.evaluate((element) => element === document.activeElement), true)

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  await mobile.goto(`${baseUrl}/tests/fixtures/assistant-widget.html`)
  const mobileLauncher = mobile.getByRole('button', { name: 'Open AI Product Assistant' })
  await mobileLauncher.tap()
  const mobileDialog = mobile.getByRole('dialog', { name: 'HESABU HELA AI Product Assistant' })
  assert.equal(await mobileDialog.isVisible(), true)
  const bounds = await mobileDialog.boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 844)
  await mobile.close()
  await page.close()
})

for (const device of ['desktop','mobile']) test(`dictation and receipt scan fill an editable draft without submitting or confirming on ${device}`, { timeout: 60000 }, async (t) => {
  const server = await createServer({configFile:path.resolve('vite.config.ts'),logLevel:'error',server:{host:'127.0.0.1',port:0}})
  await server.listen()
  const address=server.httpServer?.address()
  assert.ok(address&&typeof address!=='string')
  let browser
  try { browser=await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) }) }
  catch { await server.close(); t.skip('Playwright browser unavailable'); return }
  t.after(async()=>{await browser.close();await server.close()})
  const page=await browser.newPage(device==='mobile'?{viewport:{width:390,height:844},hasTouch:true,isMobile:true}:{})
  let proposed=0, scanned=0
  await page.addInitScript(()=>{
    class FixtureRecognition {
      start(){window.__fixtureSpeechLanguage=this.lang;setTimeout(()=>{this.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:'Add 20 bottles of water'}}]});this.onend?.()},10)}
      stop(){this.onend?.()}
      abort(){this.onend?.()}
    }
    window.SpeechRecognition=FixtureRecognition
  })
  await page.route('**/api/assistant/scan',async route=>{scanned++;assert.equal(JSON.parse(route.request().postData()).mime,'image/png');await route.fulfill({json:{text:'Bread 2 x 40\nTotal 80',truncated:false}})})
  await page.route('**/api/assistant/propose',async route=>{proposed++;await route.fulfill({json:{kind:'clarification',reply:'Please confirm what you want to do.'}})})
  await page.goto(`http://127.0.0.1:${address.port}/tests/fixtures/assistant-widget.html`)
  await page.getByRole('button',{name:'Open AI Product Assistant'}).click()
  if(device==='mobile') await page.getByLabel('Voice language').selectOption('sw-KE')
  await page.getByRole('button',{name:'Start voice input'}).click()
  await page.waitForFunction(()=>document.querySelector('[aria-label="Message the assistant"]').value.includes('20 bottles'))
  assert.equal(proposed,0)
  assert.equal(await page.evaluate(()=>window.__fixtureSpeechLanguage),device==='mobile'?'sw-KE':'en-KE')
  await page.locator('input[type=file]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from([137,80,78,71,13,10,26,10])})
  await page.waitForFunction(()=>document.querySelector('[aria-label="Message the assistant"]').value.includes('Total 80'))
  assert.equal(scanned,1)
  assert.equal(proposed,0)
  await page.getByRole('button',{name:'Send message'}).click()
  await page.getByText('Please confirm what you want to do.').waitFor()
  assert.equal(proposed,1)
})
