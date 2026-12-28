// Read-only calculations: no model output, SQL text or tenant ID from chat input.
import { decimalSubtract, decimalText, decimalDivide, decimalMultiply, decimalCompare } from './decimal.js'

const FINANCE_ROLES = new Set(['owner', 'admin', 'manager', 'accountant'])
const CATALOG_ROLES = new Set(['owner', 'admin', 'manager', 'inventory_manager'])
const FINANCE = new Set(['sales', 'profit', 'expenses', 'top_products', 'forecast'])
const HELP = 'I can show sales, profit, expenses, top products, a simple sales forecast and restock suggestions. For catalogue changes, describe the product, price and quantity; review before confirming. Try “Sales today”, “Faida mwezi huu”, “Restock suggestions”, or “Sales forecast”.'
const fail = (status, message) => Object.assign(new Error(message), { status })
export const mayUseCatalogue = role => CATALOG_ROLES.has(role)
export const mayUseInsights = role => FINANCE_ROLES.has(role) || CATALOG_ROLES.has(role)

const periods = [
  [/\b(?:yesterday|jana)\b/, 'yesterday'], [/\b(?:last 7 days|past 7 days|siku 7 zilizopita)\b/, 'last7'],
  [/\b(?:last 30 days|past 30 days|siku 30 zilizopita)\b/, 'last30'], [/\b(?:this month|mwezi huu)\b/, 'month'],
  [/\b(?:today|leo)\b/, 'today'],
]
export function classifyInsight(message) {
  const q = message.toLowerCase().trim().replace(/[?!.,]+$/g, '').replace(/\s+/g, ' ')
  const matches = periods.filter(([re]) => re.test(q))
  if (matches.length > 1) return null
  const base = matches.length ? q.replace(matches[0][0], '').trim() : q
  const period = matches[0]?.[1] ?? null
  const patterns = [
    ['sales', /^(?:(?:show(?: me)? )?(?:our |my |the )?(?:sales(?: total| summary)?|total sales|revenue|mauzo)|how much did (?:we|i) sell|how much (?:have we|have i) sold|nimeuza ngapi|tumeuza ngapi|mauzo ni ngapi)$/],
    ['profit', /^(?:(?:show(?: me)? |what is )?(?:our |my |the )?(?:profit(?: summary)?|gross profit|net profit|faida)|faida ni ngapi|how much profit did we make)$/],
    ['expenses', /^(?:(?:show(?: me)? )?(?:our |my |the )?(?:expenses(?: total)?|total expenses|matumizi|gharama)|expenses ziko ngapi)$/],
    ['top_products', /^(?:top products|best sellers|bestsellers|best selling products|bidhaa zinazouzwa zaidi)$/],
    ['forecast', /^(?:sales forecast|forecast sales|utabiri wa mauzo)$/],
    ['restock', /^(?:restock suggestions|what should i restock|what should we restock|bidhaa za kuongeza stock|niongeze stock gani)$/],
    ['help', /^(?:help|what can you do|msaada|unaweza kufanya nini)$/],
    ['trial_help', /^(?:how long is (?:the |my )?free trial|how long is (?:the |my )?trial|trial period|free trial|trial ni siku ngapi)$/],
    ['product_help', /^(?:how (?:do i|to) add (?:a )?product|how (?:do i|to) add products|jinsi ya kuongeza bidhaa)$/],
  ]
  const intent = patterns.find(([, re]) => re.test(base))?.[0]
  if (!intent || (period && ['forecast','restock','help','trial_help','product_help'].includes(intent))) return null
  return { intent, period }
}

// Resolve a date-only clarification against the immediately preceding user question.
export function resolveInsight(message, history = []) {
  const direct = classifyInsight(message)
  if (direct) return direct
  const q = message.toLowerCase().trim().replace(/[?!.,]+$/g, '')
  const period = periods.find(([re]) => re.test(q) && q.replace(re, '').trim() === '')?.[1]
  const prior = history.filter(turn => turn?.role === 'user' && typeof turn.content === 'string').at(-1)
  const previous = prior && classifyInsight(prior.content)
  return period && previous && FINANCE.has(previous.intent) && previous.intent !== 'forecast' && !previous.period ? { intent:previous.intent, period } : null
}
function dateKey(date, tz) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const part = type => parts.find(x => x.type === type).value
  return `${part('year')}-${part('month')}-${part('day')}`
}
function shift(day, offset) { return new Date(Date.parse(day+'T00:00:00Z')+offset*86400000).toISOString().slice(0,10) }
function midnight(day, tz) {
  const utc = Date.parse(day+'T00:00:00Z'); let lo=utc-48*3600000, hi=utc+48*3600000
  while(hi-lo>1000) { const mid=Math.floor((hi+lo)/2000)*1000; if(dateKey(new Date(mid),tz)<day)lo=mid;else hi=mid }
  return new Date(hi).toISOString().slice(0,23).replace('T',' ')
}
export function insightWindow(period, tz, now) {
  const today=dateKey(now,tz)
  const from=period==='yesterday'?shift(today,-1):period==='last7'?shift(today,-6):period==='last30'?shift(today,-29):period==='month'?today.slice(0,8)+'01':period==='forecast'?shift(today,-14):today
  const to=period==='forecast'||period==='yesterday'?shift(today,-1):today
  return {from,to,start:midnight(from,tz),end:midnight(shift(to,1),tz)}
}
function amount(value) { return decimalText(value ?? 0) }
function money(value,currency) { return `${currency} ${amount(value)}` }
function scopeInfo(branch) { return branch ? `Branch: ${branch.name}` : 'All branches' }
function result(reply, rows) { return {kind:'query',reply,...(rows?{rows}:{})} }
export async function runInsight(database,{bid,role,branchId=null,intent,period=null,now=new Date()}) {
  if (!Number.isSafeInteger(bid) || bid<1 || !mayUseInsights(role)) throw fail(403,'Authenticated business access required.')
  if (FINANCE.has(intent) && !FINANCE_ROLES.has(role)) throw fail(403,'Your role cannot view financial reports.')
  if (intent==='restock' && !CATALOG_ROLES.has(role)) throw fail(403,'Your role cannot view stock recommendations.')
  if (!FINANCE.has(intent) && !['restock','help','trial_help','product_help'].includes(intent)) throw fail(400,'Unsupported insight.')
  if (intent==='help') return result(mayUseCatalogue(role) ? FINANCE_ROLES.has(role) ? HELP : 'I can show restock suggestions and propose product, stock and price changes for confirmation. Try Restock suggestions.' : 'I can show read-only sales, profit, expenses, top products and a simple forecast. Try Sales today or Profit this month.')
  if (intent==='trial_help') return result('New accounts have a 7-day free trial. Check Subscription & billing for your account’s actual expiry, plan and renewal options. Legacy trials may retain their original expiry.')
  if (intent==='product_help') return result(mayUseCatalogue(role) ? 'Open Products to add items manually, or type the product name, cost price, selling price and optional opening quantity into this assistant. Review the proposed details, select a branch if required, and confirm before saving.' : 'Your current role cannot add catalogue products. Ask an authorized catalogue user.')
  if (branchId!==null && (!Number.isSafeInteger(branchId)||branchId<1)) throw fail(400,'Invalid branch.')
  const business=(await database.select('SELECT currency, timezone FROM businesses WHERE id = ? LIMIT 1',[bid]))[0]
  if (!business) throw fail(404,'Business not found.')
  const currency=/^[A-Z]{3}$/.test(business.currency??'')?business.currency:'KES'
  let branch=null
  if(branchId!==null){ branch=(await database.select('SELECT name FROM branches WHERE business_id = ? AND id = ? AND is_active = 1 LIMIT 1',[bid,branchId]))[0];if(!branch)throw fail(404,'Branch not found.') }
  const scope=scopeInfo(branch)
  if(intent==='restock'){
    const rows=branch?await database.select(`SELECT p.name, p.unit, bs.quantity AS stock, p.min_stock_level AS minimum
      FROM products p JOIN branch_stock bs ON bs.product_id=p.id AND bs.business_id=p.business_id AND bs.branch_id=?
      WHERE p.business_id=? AND p.is_active=1 AND bs.quantity<=p.min_stock_level ORDER BY (bs.quantity-p.min_stock_level),p.id LIMIT 20`,[branchId,bid]):await database.select(`SELECT name,unit,stock_quantity AS stock,min_stock_level AS minimum FROM products WHERE business_id=? AND is_active=1 AND stock_quantity<=min_stock_level ORDER BY (stock_quantity-min_stock_level),id LIMIT 20`,[bid])
    return result(`${scope}: ${rows.length} products at or below reorder level (up to 20). Suggested quantities only restore the configured minimum; check supplier lead times and demand. ${branch?'Only tracked branch balances are included. ':''}Nothing has been ordered.`,rows.map(p=>({Product:p.name,Unit:p.unit,Stock:amount(p.stock),Minimum:amount(p.minimum),'Suggested top-up':amount(decimalCompare(p.minimum,p.stock)>0?decimalSubtract(p.minimum,p.stock):0)})))
  }
  if(intent!=='forecast' && !period) return {kind:'clarification',reply:'Which period? Today, yesterday, last 7 days, last 30 days, or this month.'}
  if(intent!=='forecast' && !['today','yesterday','last7','last30','month'].includes(period))throw fail(400,'Unsupported date range.')
  const tz=business.timezone||'Africa/Nairobi';let win
  try{win=insightWindow(intent==='forecast'?'forecast':period,tz,now)}catch{throw fail(422,'Configure a valid business timezone first.')}
  const where=`s.business_id=? AND s.sale_date>=? AND s.sale_date<? AND s.status='completed'${branch?' AND s.branch_id=?':''}`
  const args=[bid,win.start,win.end,...(branch?[branchId]:[])]
  const title=`${scope} · ${win.from} to ${win.to} (${tz})`
  if(intent==='top_products'){
    const rows=await database.select(`SELECT i.product_id, i.product_name, SUM(i.quantity) AS quantity, SUM(i.line_total) AS net_sales FROM sale_items i JOIN sales s ON s.id=i.sale_id AND s.business_id=i.business_id WHERE ${where} GROUP BY i.product_id,i.product_name ORDER BY quantity DESC,i.product_id LIMIT 10`,args)
    return result(`${title}\nTop 10 recorded products by quantity sold; unit sizes may differ. Line sales exclude tax.`,rows.map(p=>({Product:p.product_name,Quantity:amount(p.quantity),'Net line sales':money(p.net_sales,currency)})))
  }
  const exp=async()=>{const rows=await database.select(`SELECT COALESCE(SUM(amount),0) AS expenses FROM expenses WHERE business_id=? AND expense_date>=? AND expense_date<=?${branch?' AND branch_id=?':''}`,[bid,win.from,win.to,...(branch?[branchId]:[])]);return rows[0]?.expenses??0}
  if(intent==='expenses')return result(`${title}\nRecorded expenses: ${money(await exp(),currency)}`)
  const rows=await database.select(`SELECT COUNT(*) AS transactions, COALESCE(SUM(s.total),0) AS total,COALESCE(SUM(s.tax_amount),0) AS tax,COALESCE(SUM(s.amount_paid),0) AS paid,COALESCE(SUM(s.outstanding_balance),0) AS outstanding FROM sales s WHERE ${where}`,args)
  const r=rows[0]??{};const total=r.total??0
  if(intent==='sales')return result(`${title}\nCompleted sales (including tax): ${money(total,currency)}\nTransactions: ${r.transactions??0}\nRecorded paid amount: ${money(r.paid,currency)}\nOutstanding on these sales: ${money(r.outstanding,currency)}\nThis is not a cash-flow report.`)
  if(intent==='forecast'){
    if(!Number(r.transactions))return result(`${title}\nNo completed sales in the last 14 complete days. Not enough data for a forecast.`)
    const forecast=decimalDivide(decimalMultiply(total,7),14)
    return result(`${title}\nRecorded sales in 14 complete days: ${money(total,currency)}\nSimple estimate for the next 7 days: ${money(forecast,currency)}. This is a historical daily-average baseline, not a guarantee; includes tax and credit, assumes similar trading conditions and does not model seasonality.`)
  }
  const costs=await database.select(`SELECT COALESCE(SUM(i.quantity*i.cost_price),0) AS cogs FROM sale_items i JOIN sales s ON s.id=i.sale_id AND s.business_id=i.business_id WHERE ${where}`,args)
  const revenue=decimalSubtract(total,r.tax??0), cogs=costs[0]?.cogs??0, expenses=await exp(),gross=decimalSubtract(revenue,cogs),net=decimalSubtract(gross,expenses)
  return result(`${title}\nNet sales excluding recorded tax: ${money(revenue,currency)}\nRecorded cost of goods: ${money(cogs,currency)}\nEstimated gross profit: ${money(gross,currency)}\nRecorded expenses: ${money(expenses,currency)}\nEstimated net profit: ${money(net,currency)}\nBased on completed sales and recorded costs only; not an audited profit statement. Tax treatment differs from the current Reports page.`)
}
