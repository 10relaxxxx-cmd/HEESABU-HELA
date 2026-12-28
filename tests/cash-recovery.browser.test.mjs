import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer} from 'vite'

test('cash sale survives lost response and reload and retries with same key', {timeout:60000}, async t=>{
  const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0}})
  await server.listen(); t.after(()=>server.close())
  let browser
  try {browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})})}
  catch {t.skip('Chromium unavailable');return}
  t.after(()=>browser.close())
  const page=await browser.newPage()
  const now=Date.now()
  const boot={business:{id:7,name:'Synthetic shop'},profile:{id:9,full_name:'Cashier'},membership:{role:'cashier',status:'active'},branches:[{id:4,name:'Main',is_default:true}],subscription:{status:'trial',created_at:new Date(now-1000).toISOString(),trial_ends_at:new Date(now+86400000).toISOString()},restrictionReason:null,restricted:false}
  const product={id:3,name:'Tea',sku:'TEA',unit:'pcs',category_id:1,stock_quantity:10,min_stock_level:2,selling_price:100,tax_rate:0,is_active:true}
  const attempts=[]
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname
    if(path==='/api/sales/checkout'){
      attempts.push(route.request().postDataJSON())
      if(attempts.length===1)return route.abort('failed')
      return route.fulfill({json:{saleId:1,deduplicated:true}})
    }
    return route.fulfill({json:path==='/api/bootstrap'?boot:path==='/api/products'?[product]:path==='/api/categories'?[]:path==='/api/sales/1'?{sale:{id:1,receipt_number:'RCP-1',total:100,amount_paid:100},items:[],payments:[]}:[]})
  })
  const url='http://127.0.0.1:'+server.httpServer.address().port+'/app/pos'
  await page.goto(url)
  await page.getByRole('button',{name:/Tea/}).click()
  await page.getByLabel('Amount received in KES').fill('100')
  await page.getByRole('button',{name:/Complete sale/}).click()
  await page.getByText(/Sale pending. Retry when connected/).waitFor()
  await page.reload()
  await page.getByText(/Unconfirmed cash sale/).waitFor()
  await page.getByRole('button',{name:'Confirm pending sale with server'}).click()
  await page.getByText('Sale recorded successfully.').waitFor()
  assert.equal(attempts.length,2)
  assert.equal(attempts[0].idempotencyKey,attempts[1].idempotencyKey)
  assert.deepEqual(attempts[0],attempts[1])
  await page.reload()
  await page.getByRole('button',{name:/Tea/}).waitFor()
  assert.equal(await page.getByText(/Unconfirmed cash sale/).count(),0)
})
