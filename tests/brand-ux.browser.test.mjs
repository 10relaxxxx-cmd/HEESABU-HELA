import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { createServer } from 'vite'

test('brand, seven-day progress, catalogue search and mobile cart work with synthetic API data', {timeout:60000}, async t => {
  const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
  await server.listen()
  t.after(()=>server.close())
  let browser
  try {browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})})}
  catch(e){t.skip('Chromium unavailable');return}
  t.after(()=>browser.close())
  const url='http://127.0.0.1:'+server.httpServer.address().port
  const start=Date.now()-86400000, end=start+7*86400000
  const product={id:1,business_id:1,name:'Milk 500ml',sku:'MILK-500',unit:'pcs',category_id:1,stock_quantity:10,min_stock_level:2,selling_price:60,cost_price:40,tax_rate:0,is_active:true,created_at:new Date(start).toISOString()}
  const bootstrap={business:{id:1,name:'Demo Shop',business_type:'retail'},profile:{id:1,full_name:'Demo Owner'},membership:{role:'owner',status:'active'},branches:[{id:1,name:'Main',is_default:true},{id:2,name:'West'}],subscription:{status:'trial',created_at:new Date(start).toISOString(),trial_ends_at:new Date(end).toISOString()},plan:{name:'Starter'},restrictionReason:null}
  const dashboard={todaySales:4500,totalRevenue:32500,grossProfit:12500,totalProducts:24,lowStockCount:3,inventoryValue:64200,outstandingCredit:3500,totalExpenses:4200,recentSales:[],bestSellers:[{name:'Milk 500ml',qty:18,revenue:1080}],dailySeries:[{date:'2026-12-27',revenue:6000,profit:2000},{date:'2026-12-28',revenue:4500,profit:1700}]}
  async function setup(page){
    await page.route('**/api/**',async route=>{
      const path=new URL(route.request().url()).pathname
      assert.equal(route.request().method(),'GET','UI checks must not write records')
      await route.fulfill({json:path==='/api/bootstrap'?bootstrap:path==='/api/products'?[product]:path==='/api/categories'?[{id:1,name:'Groceries'}]:path==='/api/stats'?{businesses:0,branches:0}:path==='/api/dashboard'?dashboard:[]})
    })
  }
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    const page=await browser.newPage({viewport,hasTouch:viewport.width<500,isMobile:viewport.width<500})
    await setup(page)
    await page.goto(url)
    await page.getByRole('heading',{name:'Sell with confidence. Know your numbers.'}).waitFor()
    assert.match(await page.title(), /HELATRACK/)
    await page.getByText('HELATRACK',{exact:true}).first().waitFor()
    await page.waitForFunction(()=>Array.from(document.images).every(i=>i.complete && i.naturalWidth>0))
    assert.ok(await page.getByRole('button',{name:'Start your 7-day free trial'}).isVisible())
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.HELA_UI_SCREENSHOTS)await page.screenshot({path:process.env.HELA_UI_SCREENSHOTS+'/landing-'+viewport.width+'.png'})
    await page.goto(url+'/app')
    await page.getByText("Today's sales",{exact:true}).waitFor()
    await page.getByText('KES 4,500.00',{exact:true}).waitFor()
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(process.env.HELA_UI_SCREENSHOTS)await page.screenshot({path:process.env.HELA_UI_SCREENSHOTS+'/dashboard-'+viewport.width+'.png'})
    await page.goto(url+'/app/pos')
    await page.getByRole('button',{name:/Milk 500ml/}).waitFor()
    await page.getByRole('button',{name:/Milk 500ml/}).click()
    if(viewport.width<500){
      await page.getByRole('button',{name:/View cart \(1\)/}).click()
      await page.getByRole('heading',{name:'Current sale'}).waitFor()
      assert.ok(await page.locator('#current-sale').evaluate(e=>document.activeElement===e))
    }
    await page.getByRole('button',{name:'Increase quantity of Milk 500ml'}).click()
    await page.getByRole('button',{name:/Complete sale/}).waitFor()
    assert.match(await page.getByRole('button',{name:/Complete sale/}).innerText(),/120/)
    await page.getByRole('button',{name:'Decrease quantity of Milk 500ml'}).click()
    assert.match(await page.getByRole('button',{name:/Complete sale/}).innerText(),/60/)
    if(process.env.HELA_UI_SCREENSHOTS)await page.screenshot({path:process.env.HELA_UI_SCREENSHOTS+'/pos-'+viewport.width+'.png'})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if(viewport.width>=500){
      assert.equal(await page.getByRole('progressbar',{name:'Trial elapsed'}).getAttribute('aria-valuenow'),'14')
      const search=page.getByRole('textbox',{name:'Search catalogue'})
      await search.fill('Milk');await search.press('Enter')
      await page.waitForURL('**/app/products?q=Milk')
      await page.getByPlaceholder('Search name, SKU or barcode…').waitFor()
      assert.equal(await page.getByPlaceholder('Search name, SKU or barcode…').inputValue(),'Milk')
      await search.fill('Bread');await search.press('Enter')
      await page.waitForURL('**/app/products?q=Bread')
      await page.waitForFunction(()=>document.querySelector('input[placeholder="Search name, SKU or barcode…"]')?.value==='Bread')
    }
    await page.close()
  }
})
