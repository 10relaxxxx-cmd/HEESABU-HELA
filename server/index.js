// HESABU HELA API server — Express + SQLite.
// All financial and inventory operations are transactional and computed
// server-side. The frontend never dictates totals or stock quantities.

import express from 'express'
import cors from 'cors'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { db, getBusiness, businessId, audit, runWithContext } from './db.js'
import { seedIfEmpty } from './seed.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001
const AUTH_PROVIDER = process.env.AUTH_PROVIDER || 'sqlite'
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY

app.use(cors())
app.use(express.json())

if (!['sqlite', 'supabase'].includes(AUTH_PROVIDER)) {
  throw new Error('AUTH_PROVIDER must be either "sqlite" or "supabase".')
}
if (AUTH_PROVIDER === 'supabase' && (!SUPABASE_URL || !SUPABASE_ANON_KEY)) {
  throw new Error('SUPABASE_URL and SUPABASE_ANON_KEY are required when AUTH_PROVIDER=supabase.')
}
if (AUTH_PROVIDER === 'sqlite') seedIfEmpty()

const PUBLIC_PATHS = new Set([
  '/api/health', '/api/auth/register', '/api/auth/login', '/api/plans', '/api/stats',
  '/api/subscription/mpesa/callback',
])

// ---------- auth ----------
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex')
  return `${salt}:${hash}`
}
function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || '').split(':')
  if (!salt || !hash) return false
  const calc = crypto.scryptSync(String(password), salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return calc.length === expected.length && crypto.timingSafeEqual(calc, expected)
}
function sha256(v) {
  return crypto.createHash('sha256').update(v).digest('hex')
}
function createSession(userId, businessId) {
  const token = crypto.randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + 30 * 86400000).toISOString()
  db.prepare('INSERT INTO sessions (token_hash, user_id, business_id, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, businessId, expires)
  return token
}
function bearerToken(req) {
  const h = req.headers.authorization || ''
  return h.startsWith('Bearer ') ? h.slice(7) : null
}

async function resolveSupabaseContext(req, token) {
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
  const { data: authData, error: authError } = await client.auth.getUser(token)
  if (authError || !authData.user) {
    return { status: 401, error: 'Authentication required.' }
  }

  const { data: memberships, error: membershipError } = await client
    .from('business_members')
    .select('id, business_id, user_id, email, full_name, role, status')
    .eq('user_id', authData.user.id)
    .eq('status', 'active')
    .order('created_at', { ascending: true })
  if (membershipError) throw membershipError

  const requestedBusinessId = req.get('X-Business-ID')
  const membership = requestedBusinessId
    ? memberships?.find((item) => item.business_id === requestedBusinessId)
    : memberships?.[0]
  if (!membership) {
    return {
      status: 403,
      error: memberships?.length
        ? 'You do not have an active membership for this business.'
        : 'Your account has no active business membership.',
    }
  }

  const { data: business, error: businessError } = await client
    .from('businesses')
    .select('*')
    .eq('id', membership.business_id)
    .maybeSingle()
  if (businessError) throw businessError
  if (!business) return { status: 403, error: 'Business access is unavailable.' }

  const { data: branches, error: branchesError } = await client
    .from('branches')
    .select('*')
    .eq('business_id', membership.business_id)
    .eq('is_active', true)
    .order('is_default', { ascending: false })
    .order('name')
  if (branchesError) throw branchesError

  const requestedBranchId = req.get('X-Branch-ID')
  const activeBranch = requestedBranchId
    ? branches?.find((item) => item.id === requestedBranchId)
    : branches?.[0]
  if (requestedBranchId && !activeBranch) {
    return { status: 403, error: 'You do not have access to the selected branch.' }
  }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('id, full_name, email, phone, avatar_url')
    .eq('id', authData.user.id)
    .maybeSingle()
  if (profileError) throw profileError

  const { data: subscription, error: subscriptionError } = await client
    .from('subscriptions')
    .select('*')
    .eq('business_id', membership.business_id)
    .maybeSingle()
  if (subscriptionError) throw subscriptionError

  let plan = null
  if (subscription?.plan_id) {
    const { data, error } = await client.from('plans').select('*').eq('id', subscription.plan_id).maybeSingle()
    if (error) throw error
    plan = data
  }

  const expiry = subscription?.status === 'trial'
    ? subscription.trial_ends_at
    : subscription?.current_period_end
  const restricted = !subscription
  || ['expired', 'cancelled', 'past_due'].includes(subscription.status)
  || (expiry ? new Date(expiry).getTime() < Date.now() : false)
  return {
    client,
    user: authData.user,
    business,
    branches: branches ?? [],
    activeBranch: activeBranch ?? null,
    membership,
    profile,
    subscription,
    plan,
    restricted,
  }
}

// Resolve business and branch memberships from PostgreSQL when Supabase Auth is enabled.
app.use(async (req, res, next) => {
  if (AUTH_PROVIDER === 'supabase') {
    if (PUBLIC_PATHS.has(req.path)) return next()
    const token = bearerToken(req)
    if (!token) return res.status(401).json({ error: 'Authentication required.' })

    try {
      const context = await resolveSupabaseContext(req, token)
      if (context.error) return res.status(context.status).json({ error: context.error })
      req.supabaseAuth = context
      req.role = context.membership.role
      return runWithContext({ businessId: context.business.id }, next)
    } catch (error) {
      console.error('Supabase authentication or membership lookup failed.', error)
      return res.status(503).json({ error: 'Unable to verify business access right now.' })
    }
  }

  // SQLite session context remains available until the approved cutover.
  const token = bearerToken(req)
  let bid = null
  if (token) {
    const sess = db.prepare("SELECT * FROM sessions WHERE token_hash = ? AND expires_at > datetime('now')").get(sha256(token))
    if (sess) {
      req.session = sess
      bid = sess.business_id
    }
  }
  runWithContext({ businessId: bid }, next)
})

// Demo/development access: without a token, requests fall back to the seeded
// demo business. NEVER enabled in production — a public SaaS must authenticate.
function demoAccess() {
  return process.env.NODE_ENV !== 'production' && process.env.DEMO_ACCESS !== '0'
}

// Resolve the caller's role in their business from the membership table.
function resolveRole(req) {
  if (!req.session) return demoAccess() ? 'owner' : null
  const user = db.prepare('SELECT email FROM users WHERE id = ?').get(req.session.user_id)
  if (!user) return null
  const m = db.prepare("SELECT role, status FROM business_members WHERE business_id = ? AND email = ?")
    .get(req.session.business_id, user.email)
  if (!m || m.status !== 'active') return null
  return m.role
}

// Stop-ship gate: in production every API call must carry a valid session.
app.use((req, res, next) => {
  if (PUBLIC_PATHS.has(req.path)) return next()
  if (req.supabaseAuth) return next()
  if (req.session) {
    const role = resolveRole(req)
    if (!role) return res.status(403).json({ error: 'Your account has no active membership for this business.' })
    req.role = role
    return next()
  }
  if (demoAccess()) {
    req.role = 'owner'
    return next()
  }
  return res.status(401).json({ error: 'Authentication required.' })
})

// Membership-scoped authorization: only active members with an allowed role
// may execute the route.
// Role groups for membership-scoped authorization.
const CATALOG_ROLES = ['owner', 'admin', 'manager', 'inventory_manager']
const SELL_ROLES = ['owner', 'admin', 'manager', 'cashier']
const OPS_ROLES = ['owner', 'admin', 'manager', 'accountant']
const PURCHASE_ROLES = ['owner', 'admin', 'manager', 'accountant', 'inventory_manager']
const ADMIN_ROLES = ['owner', 'admin']
const ASSIGNABLE_ROLES = ['admin', 'manager', 'cashier', 'inventory_manager', 'accountant']

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.role) return res.status(403).json({ error: 'Authentication required.' })
    if (!roles.includes(req.role)) {
      return res.status(403).json({ error: `This action requires one of: ${roles.join(', ')}. You are ${req.role}.` })
    }
    next()
  }
}

// Server-side subscription enforcement: flip expired trials/periods, then
// block mutations while restricted (reads remain available — data is safe).
function subscriptionState(bid) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(bid)
  if (!sub) return { sub: null, restricted: true }
  const now = Date.now()
  let status = sub.status
  const trialEnd = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : null
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end).getTime() : null
  if (status === 'trial' && trialEnd && trialEnd < now) status = 'expired'
  if (status === 'active' && periodEnd && periodEnd < now) status = 'expired'
  if (status !== sub.status) {
    db.prepare("UPDATE subscriptions SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, sub.id)
    sub.status = status
  }
  const restricted = ['expired', 'cancelled', 'past_due'].includes(status)
  return { sub, restricted }
}

function requireActiveSubscription(req, res, next) {
  if (req.supabaseAuth) {
    if (req.supabaseAuth.restricted) {
      return res.status(403).json({ error: 'Your subscription has expired. Renew to continue.', code: 'SUBSCRIPTION_EXPIRED' })
    }
    return next()
  }
  const bid = businessId()
  if (!bid) return res.status(404).json({ error: 'No business found.' })
  const { restricted } = subscriptionState(bid)
  if (restricted) {
    return res.status(403).json({ error: 'Your subscription has expired. Renew to continue.', code: 'SUBSCRIPTION_EXPIRED' })
  }
  next()
}

// ---------- helpers ----------
const bool = (v) => (v === 1 || v === true ? true : false)

function normBusiness(b) {
  if (!b) return null
  return { ...b, allow_negative_stock: bool(b.allow_negative_stock) }
}
function normProduct(p) {
  if (!p) return null
  return { ...p, is_active: bool(p.is_active) }
}
function normBranch(b) {
  if (!b) return null
  return { ...b, is_default: bool(b.is_default), is_active: bool(b.is_active) }
}
function normNotification(n) {
  if (!n) return null
  return { ...n, is_read: bool(n.is_read) }
}

function requireBusiness(res) {
  const bid = businessId()
  if (!bid) {
    res.status(404).json({ error: 'No business found. Run the seed or create a business first.' })
    return null
  }
  return bid
}

function assertBranchBelongsToBusiness(branchId, bid) {
  if (branchId !== null && branchId !== undefined && branchId !== '' &&
      !db.prepare('SELECT 1 FROM branches WHERE id = ? AND business_id = ?').get(branchId, bid)) {
    throw new Error('Branch not found')
  }
}

function assertCustomerBelongsToBusiness(customerId, bid) {
  if (customerId !== null && customerId !== undefined && customerId !== '' &&
      !db.prepare('SELECT 1 FROM customers WHERE id = ? AND business_id = ?').get(customerId, bid)) {
    throw new Error('Customer not found')
  }
}

function assertOptionalEntityBelongsToBusiness(table, entityId, bid, label) {
  if (entityId !== null && entityId !== undefined && entityId !== '' &&
      !db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND business_id = ?`).get(entityId, bid)) {
    throw new Error(`${label} not found`)
  }
}

function generateSKU() {
  return 'SKU-' + Math.random().toString(16).slice(2, 10).toUpperCase()
}

/**
 * Records a stock movement and updates the product balance.
 * MUST be called inside a db.transaction().
 */
function recordStockMovement(bid, branchId, productId, type, qty, refType, refId, notes) {
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND business_id = ?').get(productId, bid)
  if (!product) throw new Error('Product not found')
  assertBranchBelongsToBusiness(branchId, bid)
  const biz = db.prepare('SELECT allow_negative_stock FROM businesses WHERE id = ?').get(bid)
  const prev = Number(product.stock_quantity)
  const delta = Math.abs(Number(qty))
  const next = ['sold', 'damaged', 'transfer_out'].includes(type) ? prev - delta : prev + delta
  if (next < 0 && !bool(biz.allow_negative_stock)) {
    throw new Error(`Insufficient stock for ${product.name}: would go negative`)
  }
  db.prepare('UPDATE products SET stock_quantity = ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
    .run(next, productId, bid)
  // Maintain per-branch book stock. Positive movements create the branch row;
  // negative movements only adjust rows that already exist (untracked branches
  // never go negative — transfers pre-check the source branch).
  if (branchId) {
    const signed = ['sold', 'damaged', 'transfer_out'].includes(type) ? -delta : delta
    if (signed > 0) {
      db.prepare(
        `INSERT INTO branch_stock (branch_id, product_id, quantity) VALUES (?, ?, ?)
         ON CONFLICT(branch_id, product_id) DO UPDATE SET quantity = quantity + excluded.quantity, updated_at = datetime('now')`
      ).run(branchId, productId, signed)
    } else {
      db.prepare("UPDATE branch_stock SET quantity = quantity + ?, updated_at = datetime('now') WHERE branch_id = ? AND product_id = ?")
        .run(signed, branchId, productId)
    }
  }
  db.prepare(
    `INSERT INTO inventory_movements (business_id, branch_id, product_id, movement_type, quantity, previous_quantity, new_quantity, reference_type, reference_id, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(bid, branchId ?? null, productId, type, delta, prev, next, refType ?? null, refId ?? null, notes ?? null)
  return next
}

function notify(bid, type, title, message) {
  db.prepare('INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)').run(bid, type, title, message)
}

function checkLowStock(bid, productId) {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(productId)
  if (p && Number(p.stock_quantity) <= Number(p.min_stock_level) && bool(p.is_active)) {
    notify(bid, 'low_stock', 'Low stock alert', `${p.name} is at ${p.stock_quantity} ${p.unit} (minimum ${p.min_stock_level}).`)
  }
}

// ---------- health ----------
app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'hesabuhela-api' }))

// ---------- auth routes ----------
app.post('/api/auth/register', (req, res) => {
  if (AUTH_PROVIDER === 'supabase') {
    return res.status(410).json({ error: 'Registration is handled by Supabase Auth.' })
  }
  const body = req.body || {}
  const businessName = String(body.businessName ?? '').trim()
  const ownerName = String(body.ownerName ?? '').trim()
  const email = String(body.email ?? '').trim().toLowerCase()
  const phone = String(body.phone ?? '').trim()
  const password = String(body.password ?? '')
  const businessType = String(body.businessType ?? 'general_retail').trim()
  const location = String(body.location ?? '').trim()

  const errors = []
  if (businessName.length < 2) errors.push('Business name is required.')
  if (ownerName.length < 2) errors.push('Your full name is required.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Enter a valid email address.')
  if (phone && !/^(\+?254|0)[17]\d{8}$/.test(phone.replace(/[\s-]/g, ''))) errors.push('Enter a valid Kenyan phone number (e.g. 0712 345 678).')
  if (password.length < 6) errors.push('Password must be at least 6 characters.')
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.' })
  }
  const trialPlan = db.prepare(
    "SELECT id FROM plans WHERE is_active = 1 ORDER BY CASE WHEN name IN ('Mwananchi Business', 'Business') THEN 0 ELSE 1 END, monthly_price_kes LIMIT 1"
  ).get()
  if (!trialPlan) return res.status(500).json({ error: 'No subscription plans are configured yet.' })

  const trialEndsAt = new Date(Date.now() + 30 * 86400000).toISOString()
  let token = null
  const created = db.transaction(() => {
    const u = db.prepare('INSERT INTO users (email, password_hash, full_name, phone) VALUES (?, ?, ?, ?)')
      .run(email, hashPassword(password), ownerName, phone || null)
    const bRes = db.prepare('INSERT INTO businesses (name, business_type, phone, email, location) VALUES (?, ?, ?, ?, ?)')
      .run(businessName, businessType, phone || null, email, location || null)
    const newBid = Number(bRes.lastInsertRowid)
    db.prepare('INSERT INTO branches (business_id, name, location, is_default) VALUES (?, ?, ?, 1)')
      .run(newBid, 'Main Branch', location || null)
    db.prepare("INSERT INTO business_members (business_id, email, full_name, phone, role, status) VALUES (?, ?, ?, ?, 'owner', 'active')")
      .run(newBid, email, ownerName, phone || null)
    db.prepare("INSERT INTO subscriptions (business_id, plan_id, status, trial_ends_at) VALUES (?, ?, 'trial', ?)")
      .run(newBid, trialPlan.id, trialEndsAt)
    db.prepare('INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)')
      .run(newBid, 'welcome', 'Welcome to HESABU HELA', 'Your 30-day free trial has started. Add your products to begin selling.')
    token = createSession(u.lastInsertRowid, newBid)
    audit(newBid, 'auth.register', 'businesses', newBid, { email })
    return normBusiness(db.prepare('SELECT * FROM businesses WHERE id = ?').get(newBid))
  })()

  res.status(201).json({ token, business: created, trialEndsAt, plan: trialPlan })
})

app.post('/api/auth/login', (req, res) => {
  if (AUTH_PROVIDER === 'supabase') {
    return res.status(410).json({ error: 'Sign in is handled by Supabase Auth.' })
  }
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const password = String(req.body?.password ?? '')
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' })

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email)
  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'Incorrect email or password.' })
  }
  const wantedBusiness = req.body.businessId ? Number(req.body.businessId) : null
  const member = wantedBusiness
    ? db.prepare("SELECT * FROM business_members WHERE email = ? AND business_id = ? AND status = 'active'").get(email, wantedBusiness)
    : db.prepare("SELECT * FROM business_members WHERE email = ? AND status = 'active' ORDER BY id LIMIT 1").get(email)
  if (!member) return res.status(403).json({ error: 'No active business membership found for this account.' })

  const token = createSession(user.id, member.business_id)
  const business = normBusiness(db.prepare('SELECT * FROM businesses WHERE id = ?').get(member.business_id))
  audit(member.business_id, 'auth.login', 'users', user.id, { email })
  res.json({ token, business })
})

app.post('/api/auth/logout', (req, res) => {
  if (AUTH_PROVIDER === 'supabase') {
    return res.status(405).json({ error: 'Sign out through Supabase Auth.' })
  }
  const token = bearerToken(req)
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token))
  res.json({ ok: true })
})

// ---------- bootstrap (session context) ----------
app.get('/api/bootstrap', (req, res) => {
  if (req.supabaseAuth) {
    const { business, branches, subscription, plan, membership, profile, restricted } = req.supabaseAuth
    return res.json({ business, branches, subscription, plan, membership, profile, restricted })
  }
  const business = normBusiness(getBusiness())
  if (!business) return res.json({ business: null, branches: [], subscription: null, plan: null, membership: null, profile: null })
  const bid = business.id
  const branches = db.prepare('SELECT * FROM branches WHERE business_id = ? AND is_active = 1 ORDER BY is_default DESC, id').all(bid).map(normBranch)
  const { sub: subscription, restricted } = subscriptionState(bid)
  const plan = subscription ? db.prepare('SELECT * FROM plans WHERE id = ?').get(subscription.plan_id) ?? null : null
  const owner = db.prepare('SELECT * FROM business_members WHERE business_id = ? AND role = ? ORDER BY id LIMIT 1').get(bid, 'owner') ?? null
  const membership = owner ? { id: owner.id, business_id: bid, user_id: null, email: owner.email, full_name: owner.full_name, role: owner.role, status: owner.status } : null
  const profile = owner ? { id: 0, full_name: owner.full_name ?? 'Owner', email: owner.email, phone: owner.phone ?? null, avatar_url: null } : null
  res.json({ business, branches, subscription, plan, membership, profile, restricted })
})

// ---------- plans ----------
app.get('/api/plans', (_req, res) => {
  res.json(db.prepare('SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order').all())
})

// ---------- support tickets ----------
app.post('/api/support/tickets', async (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  const email = String(req.body?.email ?? '').trim()
  const subject = String(req.body?.subject ?? '').trim().replace(/\s+/g, ' ')
  const message = String(req.body?.message ?? '').trim()
  const errors = []
  if (!name || name.length > 120) errors.push('Enter your name (up to 120 characters).')
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push('Enter a valid reply-to email address.')
  }
  if (!subject || subject.length > 120) errors.push('Enter a subject (up to 120 characters).')
  if (message.length < 10 || message.length > 5000) {
    errors.push('Your message must be between 10 and 5000 characters.')
  }
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  const { RESEND_API_KEY, SUPPORT_EMAIL, SUPPORT_FROM_EMAIL } = process.env
  if (!RESEND_API_KEY || !SUPPORT_EMAIL || !SUPPORT_FROM_EMAIL) {
    return res.status(503).json({
      error: 'Support email is not configured. Please contact the service administrator.',
    })
  }

  const ticketId = crypto.randomUUID()
  const business = getBusiness()
  const text = [
    `Ticket: ${ticketId}`,
    `Name: ${name}`,
    `Reply-to: ${email}`,
    `Business: ${business?.name ?? 'Unknown'}`,
    `Business ID: ${business?.id ?? 'Unknown'}`,
    '',
    message,
  ].join('\n')

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: SUPPORT_FROM_EMAIL,
        to: [SUPPORT_EMAIL],
        reply_to: email,
        subject: `[HESABU HELA Support #${ticketId}] ${subject}`,
        text,
      }),
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) {
      console.error(`Support ticket delivery failed with status ${response.status}.`)
      return res.status(502).json({
        error: 'Could not send your ticket right now. Please try again later.',
      })
    }
    return res.status(201).json({ ticketId })
  } catch (error) {
    console.error('Support ticket delivery failed:', error)
    return res.status(502).json({
      error: 'Could not send your ticket right now. Please try again later.',
    })
  }
})

// ---------- public landing stats ----------
// Live aggregates so the marketing figures update themselves as businesses
// register and sell. Aggregate counts/totals only — never tenant-identifying.
app.get('/api/stats', (_req, res) => {
  try {
    const registeredBusinesses = `
      SELECT DISTINCT b.id
      FROM businesses b
      JOIN sessions s ON s.business_id = b.id
    `
    const businesses = db.prepare(`SELECT COUNT(*) AS c FROM (${registeredBusinesses})`).get().c
    const products = db.prepare(`
      SELECT COUNT(*) AS c
      FROM products p
      JOIN (${registeredBusinesses}) b ON b.id = p.business_id
      WHERE p.is_active = 1
    `).get().c
    const branches = db.prepare(`
      SELECT COUNT(*) AS c
      FROM branches br
      JOIN (${registeredBusinesses}) b ON b.id = br.business_id
      WHERE br.is_active = 1
    `).get().c
    const sales30d = db.prepare(
      `SELECT COALESCE(SUM(sales.total), 0) AS s
       FROM sales
       JOIN (${registeredBusinesses}) b ON b.id = sales.business_id
       WHERE sales.status != 'voided' AND sales.sale_date >= datetime('now', '-30 days')`
    ).get().s
    const todaySales = db.prepare(
      `SELECT COALESCE(SUM(sales.total), 0) AS s
       FROM sales
       JOIN (${registeredBusinesses}) b ON b.id = sales.business_id
       WHERE sales.status != 'voided' AND sales.sale_date >= datetime('now', 'start of day')`
    ).get().s
    const lowStock = db.prepare(
      `SELECT COUNT(*) AS c
       FROM products p
       JOIN (${registeredBusinesses}) b ON b.id = p.business_id
       WHERE p.is_active = 1 AND p.stock_quantity <= p.min_stock_level`
    ).get().c
    const latest = db.prepare(
      `SELECT sales.total
       FROM sales
       JOIN (${registeredBusinesses}) b ON b.id = sales.business_id
       WHERE sales.status != 'voided'
       ORDER BY sales.id DESC LIMIT 1`
    ).get()
    res.json({
      businesses,
      products,
      branches,
      sales30d: Number(sales30d) || 0,
      todaySales: Number(todaySales) || 0,
      lowStock,
      latestSale: latest ? Number(latest.total) : null,
    })
  } catch {
    res.status(500).json({ error: 'Could not load stats' })
  }
})

// ---------- categories ----------
app.get('/api/categories', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM product_categories WHERE business_id = ? ORDER BY name').all(bid))
})
app.post('/api/categories', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { name, description } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'Category name is required' })
  try {
    const r = db.prepare('INSERT INTO product_categories (business_id, name, description) VALUES (?, ?, ?)').run(bid, name.trim(), description || null)
    res.status(201).json(db.prepare('SELECT * FROM product_categories WHERE id = ?').get(Number(r.lastInsertRowid)))
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.put('/api/categories/:id', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { name, description } = req.body
  try {
    db.prepare('UPDATE product_categories SET name = ?, description = ? WHERE id = ? AND business_id = ?').run(name, description || null, req.params.id, bid)
    const category = db.prepare('SELECT * FROM product_categories WHERE id = ? AND business_id = ?').get(req.params.id, bid)
    if (!category) return res.status(404).json({ error: 'Category not found' })
    res.json(category)
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.delete('/api/categories/:id', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('DELETE FROM product_categories WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  res.json({ ok: true })
})

// ---------- products ----------
app.get('/api/products', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM products WHERE business_id = ? ORDER BY created_at DESC').all(bid).map(normProduct))
})
app.post('/api/products/generate-sku', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  let sku
  do { sku = generateSKU() } while (db.prepare('SELECT 1 FROM products WHERE business_id = ? AND sku = ?').get(bid, sku))
  res.json({ sku })
})
app.post('/api/products', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.name?.trim() || !b.sku?.trim()) return res.status(400).json({ error: 'Name and SKU are required' })
  if (Number(b.cost_price) < 0 || Number(b.selling_price) < 0) return res.status(400).json({ error: 'Prices cannot be negative' })
  try {
    assertOptionalEntityBelongsToBusiness('product_categories', b.category_id, bid, 'Category')
    assertOptionalEntityBelongsToBusiness('suppliers', b.supplier_id, bid, 'Supplier')
    const r = db.prepare(
      `INSERT INTO products (business_id, category_id, supplier_id, name, sku, barcode, description, cost_price, selling_price, stock_quantity, min_stock_level, unit, tax_rate, image_url, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(bid, b.category_id || null, b.supplier_id || null, b.name.trim(), b.sku.trim(), b.barcode || null, b.description || null,
      Number(b.cost_price) || 0, Number(b.selling_price) || 0, 0, Number.isFinite(Number(b.min_stock_level)) ? Number(b.min_stock_level) : 5, b.unit || 'pcs', Number(b.tax_rate) || 0, b.image_url || null, b.is_active === false ? 0 : 1)
    audit(bid, 'product.create', 'product', Number(r.lastInsertRowid), { name: b.name })
    res.status(201).json(normProduct(db.prepare('SELECT * FROM products WHERE id = ?').get(Number(r.lastInsertRowid))))
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.put('/api/products/:id', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  const fields = ['name', 'sku', 'barcode', 'description', 'category_id', 'supplier_id', 'cost_price', 'selling_price', 'min_stock_level', 'unit', 'tax_rate', 'image_url', 'is_active']
  const sets = [], vals = []
  for (const f of fields) {
    if (b[f] !== undefined) {
      sets.push(`${f} = ?`)
      vals.push(f === 'is_active' ? (b[f] ? 1 : 0) : b[f])
    }
  }
  if (!sets.length) return res.status(400).json({ error: 'Nothing to update' })
  sets.push("updated_at = datetime('now')")
  vals.push(req.params.id, bid)
  try {
    if (b.category_id !== undefined) assertOptionalEntityBelongsToBusiness('product_categories', b.category_id, bid, 'Category')
    if (b.supplier_id !== undefined) assertOptionalEntityBelongsToBusiness('suppliers', b.supplier_id, bid, 'Supplier')
    const r = db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ? AND business_id = ?`).run(...vals)
    if (r.changes === 0) return res.status(404).json({ error: 'Product not found' })
    const row = db.prepare('SELECT * FROM products WHERE id = ? AND business_id = ?').get(req.params.id, bid)
    res.json(normProduct(row))
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.post('/api/products/:id/archive', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const r = db.prepare('UPDATE products SET is_active = 0, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  if (r.changes === 0) return res.status(404).json({ error: 'Product not found' })
  audit(bid, 'product.archive', 'product', Number(req.params.id))
  res.json({ ok: true })
})
app.post('/api/products/:id/restore', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const r = db.prepare('UPDATE products SET is_active = 1, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  if (r.changes === 0) return res.status(404).json({ error: 'Product not found' })
  res.json({ ok: true })
})

// ---------- inventory ----------
app.get('/api/inventory/movements', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const productId = req.query.productId
  const rows = productId
    ? db.prepare('SELECT * FROM inventory_movements WHERE business_id = ? AND product_id = ? ORDER BY created_at DESC LIMIT 200').all(bid, productId)
    : db.prepare('SELECT * FROM inventory_movements WHERE business_id = ? ORDER BY created_at DESC LIMIT 200').all(bid)
  res.json(rows)
})
app.post('/api/inventory/adjust', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { branchId, productId, movementType, quantity, notes } = req.body
  if (!productId || !movementType || !(Number(quantity) > 0)) {
    return res.status(400).json({ error: 'Product, movement type and a positive quantity are required' })
  }
  try {
    assertBranchBelongsToBusiness(branchId, bid)
    const tx = db.transaction(() => recordStockMovement(bid, branchId ?? null, Number(productId), movementType, Number(quantity), null, null, notes || null))
    const newQty = tx()
    checkLowStock(bid, Number(productId))
    audit(bid, 'stock.adjust', 'product', Number(productId), { movementType, quantity })
    res.json({ newQuantity: newQty })
  } catch (e) { res.status(400).json({ error: e.message }) }
})

// ---------- sales ----------
app.get('/api/sales', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM sales WHERE business_id = ? ORDER BY sale_date DESC LIMIT 200').all(bid))
})
app.get('/api/sales/:id', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!sale) return res.status(404).json({ error: 'Sale not found' })
  const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(req.params.id)
  const payments = db.prepare('SELECT * FROM sale_payments WHERE sale_id = ?').all(req.params.id)
  res.json({ sale, items, payments })
})


app.post('/api/sales/checkout', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res)
  if (!bid) return

  const {
    branchId,
    customerId,
    items,
    payments: submittedPayments,
    discountTotal,
    idempotencyKey,
  } = req.body

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Cart is empty' })
  }

  // Validate payment data before starting the transaction.
  const payments = submittedPayments ?? []

  if (!Array.isArray(payments)) {
    return res.status(400).json({ error: 'Payments must be an array.' })
  }

  const validatedPayments = []

  for (const payment of payments) {
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) {
      return res.status(400).json({ error: 'Invalid payment entry.' })
    }

    const method = String(payment.method ?? '').trim()
    const amount = Number(payment.amount)
    const reference = payment.reference == null
      ? null
      : String(payment.reference).trim()

    if (!method || method.length > 50) {
      return res.status(400).json({ error: 'A valid payment method is required.' })
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Payment amounts must be positive valid numbers.' })
    }

    if (reference && reference.length > 200) {
      return res.status(400).json({ error: 'Payment reference is too long.' })
    }

    validatedPayments.push({ method, amount, reference })
  }

  // Idempotency: a retried submission returns the original sale.
  if (idempotencyKey) {
    const existing = db.prepare(
      'SELECT id FROM sales WHERE business_id = ? AND idempotency_key = ?'
    ).get(bid, idempotencyKey)

    if (existing) {
      return res.json({ saleId: existing.id, deduplicated: true })
    }
  }

  try {
    const tx = db.transaction(() => {
      assertBranchBelongsToBusiness(branchId, bid)
      assertCustomerBelongsToBusiness(customerId, bid)

      // Recompute everything from authoritative product data.
      let subtotal = 0
      let taxTotal = 0
      const lines = []

      for (const item of items) {
        const p = db.prepare(
          'SELECT * FROM products WHERE id = ? AND business_id = ?'
        ).get(item.product_id, bid)

        if (!p) throw new Error('Product not found')

        const qty = Number(item.quantity)

        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error('Invalid quantity')
        }

        if (Number(p.stock_quantity) < qty) {
          const biz = db.prepare(
            'SELECT allow_negative_stock FROM businesses WHERE id = ?'
          ).get(bid)

          if (!bool(biz.allow_negative_stock)) {
            throw new Error(`Insufficient stock for ${p.name}`)
          }
        }

        const line = qty * Number(p.selling_price)
        const tax = line * (Number(p.tax_rate) / 100)

        subtotal += line
        taxTotal += tax

        lines.push({
          p,
          qty,
          line,
          tax,
          discount: Number(item.discount_amount) || 0,
        })
      }

      const requestedDiscount = Number(discountTotal ?? 0)

      if (!Number.isFinite(requestedDiscount) || requestedDiscount < 0) {
        throw new Error('Invalid sale discount')
      }

      const discount = Math.min(requestedDiscount, subtotal)
      const total = Math.max(0, subtotal - discount + taxTotal)

      const paid = validatedPayments.reduce(
        (sum, payment) => sum + payment.amount,
        0
      )

      if (!Number.isFinite(paid)) {
        throw new Error('Invalid total payment amount')
      }

      if (paid > total + 0.000001) {
        throw new Error('Payment exceeds the sale total')
      }

      const count = db.prepare(
        'SELECT COUNT(*) AS c FROM sales WHERE business_id = ?'
      ).get(bid).c

      const receipt = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(count + 1).padStart(5, '0')}`

      const status = paid >= total ? 'paid' : paid > 0 ? 'partial' : 'unpaid'

      const sale = db.prepare(
        `INSERT INTO sales (
          business_id, branch_id, customer_id, receipt_number,
          subtotal, discount_amount, tax_amount, total,
          amount_paid, outstanding_balance, payment_status, idempotency_key
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        bid,
        branchId ?? null,
        customerId ?? null,
        receipt,
        subtotal,
        discount,
        taxTotal,
        total,
        paid,
        Math.max(0, total - paid),
        status,
        idempotencyKey ?? null
      )

      const saleId = Number(sale.lastInsertRowid)

      for (const l of lines) {
        db.prepare(
          `INSERT INTO sale_items (
            sale_id, product_id, product_name, quantity,
            unit_price, cost_price, discount_amount, tax_amount, line_total
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          saleId,
          l.p.id,
          l.p.name,
          l.qty,
          l.p.selling_price,
          l.p.cost_price,
          l.discount,
          l.tax,
          l.line - l.discount
        )

        recordStockMovement(
          bid,
          branchId ?? null,
          l.p.id,
          'sold',
          l.qty,
          'sale',
          saleId,
          null
        )
      }

      for (const payment of validatedPayments) {
        db.prepare(
          `INSERT INTO sale_payments (sale_id, method, amount, reference)
           VALUES (?, ?, ?, ?)`
        ).run(
          saleId,
          payment.method,
          payment.amount,
          payment.reference
        )
      }

      if (customerId) {
        db.prepare(
          `UPDATE customers
           SET outstanding_balance = outstanding_balance + ?,
               total_purchases = total_purchases + ?,
               last_purchase_at = datetime('now'),
               updated_at = datetime('now')
           WHERE id = ? AND business_id = ?`
        ).run(
          Math.max(0, total - paid),
          total,
          customerId,
          bid
        )
      }

      audit(bid, 'sale.create', 'sale', saleId, { receipt, total })

      return saleId
    })

    const saleId = tx()

    res.status(201).json({ saleId })

  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})


// ---------- customers ----------
app.get('/api/customers', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM customers WHERE business_id = ? ORDER BY name').all(bid))
})
app.post('/api/customers', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.name?.trim()) return res.status(400).json({ error: 'Customer name is required' })
  const r = db.prepare(
    `INSERT INTO customers (business_id, name, phone, email, location, notes, credit_limit) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(bid, b.name.trim(), b.phone || null, b.email || null, b.location || null, b.notes || null, Number(b.credit_limit) || 0)
  res.status(201).json(db.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').get(Number(r.lastInsertRowid), bid))
})
app.put('/api/customers/:id', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  const updated = db.prepare(
    `UPDATE customers SET name = ?, phone = ?, email = ?, location = ?, notes = ?, credit_limit = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ?`
  ).run(b.name, b.phone || null, b.email || null, b.location || null, b.notes || null, Number(b.credit_limit) || 0, req.params.id, bid)
  if (!updated.changes) return res.status(404).json({ error: 'Customer not found' })
  res.json(db.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').get(req.params.id, bid))
})
app.delete('/api/customers/:id', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('DELETE FROM customers WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  res.json({ ok: true })
})
app.post('/api/customers/:id/repay', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { amount, method, reference } = req.body
  const amt = Number(amount)
  if (!(amt > 0)) return res.status(400).json({ error: 'Amount must be positive' })
  try {
    const tx = db.transaction(() => {
      const c = db.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').get(req.params.id, bid)
      if (!c) throw new Error('Customer not found')
      if (amt > Number(c.outstanding_balance)) throw new Error('Payment exceeds outstanding balance')
      db.prepare('INSERT INTO customer_payments (business_id, customer_id, amount, method, reference) VALUES (?, ?, ?, ?, ?)')
        .run(bid, req.params.id, amt, method || 'cash', reference || null)
      db.prepare('UPDATE customers SET outstanding_balance = outstanding_balance - ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
        .run(amt, req.params.id, bid)
      audit(bid, 'customer.repay', 'customer', Number(req.params.id), { amount: amt })
    })
    tx()
    res.json({ ok: true })
  } catch (e) { res.status(400).json({ error: e.message }) }
})

// ---------- suppliers ----------
app.get('/api/suppliers', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM suppliers WHERE business_id = ? ORDER BY business_name').all(bid))
})
app.post('/api/suppliers', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.business_name?.trim()) return res.status(400).json({ error: 'Business name is required' })
  const r = db.prepare(
    `INSERT INTO suppliers (business_id, business_name, contact_person, phone, email, location, payment_terms, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(bid, b.business_name.trim(), b.contact_person || null, b.phone || null, b.email || null, b.location || null, b.payment_terms || null, b.notes || null)
  res.status(201).json(db.prepare('SELECT * FROM suppliers WHERE id = ? AND business_id = ?').get(Number(r.lastInsertRowid), bid))
})
app.put('/api/suppliers/:id', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  const updated = db.prepare(
    `UPDATE suppliers SET business_name = ?, contact_person = ?, phone = ?, email = ?, location = ?, payment_terms = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ?`
  ).run(b.business_name, b.contact_person || null, b.phone || null, b.email || null, b.location || null, b.payment_terms || null, b.notes || null, req.params.id, bid)
  if (!updated.changes) return res.status(404).json({ error: 'Supplier not found' })
  res.json(db.prepare('SELECT * FROM suppliers WHERE id = ? AND business_id = ?').get(req.params.id, bid))
})
app.delete('/api/suppliers/:id', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('DELETE FROM suppliers WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  res.json({ ok: true })
})

// ---------- purchases ----------
app.get('/api/purchases', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM purchases WHERE business_id = ? ORDER BY created_at DESC').all(bid))
})
app.get('/api/purchases/:id', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const purchase = db.prepare('SELECT * FROM purchases WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!purchase) return res.status(404).json({ error: 'Purchase not found' })
  const items = db.prepare(
    `SELECT pi.*, p.name AS product_name FROM purchase_items pi JOIN products p ON p.id = pi.product_id WHERE pi.purchase_id = ?`
  ).all(req.params.id)
  res.json({ purchase, items })
})
app.post('/api/purchases', requireRole(...PURCHASE_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.purchase_reference?.trim()) return res.status(400).json({ error: 'Purchase reference is required' })
  if (!Array.isArray(b.items) || b.items.length === 0) return res.status(400).json({ error: 'Add at least one item' })
  try {
    const tx = db.transaction(() => {
      assertBranchBelongsToBusiness(b.branch_id, bid)
      assertOptionalEntityBelongsToBusiness('suppliers', b.supplier_id, bid, 'Supplier')
      const total = b.items.reduce((s, i) => s + Number(i.quantity) * Number(i.cost_price), 0)
      const purchase = db.prepare(
        `INSERT INTO purchases (business_id, branch_id, supplier_id, purchase_reference, invoice_reference, status, payment_status, total_amount, received_date)
         VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?)`
      ).run(bid, b.branch_id ?? null, b.supplier_id ?? null, b.purchase_reference.trim(), b.invoice_reference || null, b.payment_status || 'unpaid', total, b.received_date || null)
      const purchaseId = Number(purchase.lastInsertRowid)
      for (const item of b.items) {
        const qty = Number(item.quantity), cost = Number(item.cost_price)
        if (!(qty > 0)) throw new Error('Invalid quantity')
        db.prepare('INSERT INTO purchase_items (purchase_id, product_id, quantity, cost_price, line_total) VALUES (?, ?, ?, ?, ?)')
          .run(purchaseId, item.product_id, qty, cost, qty * cost)
        recordStockMovement(bid, b.branch_id ?? null, Number(item.product_id), 'received', qty, 'purchase', purchaseId, `Purchase ${b.purchase_reference}`)
        // Latest purchase cost becomes the product cost price.
        db.prepare('UPDATE products SET cost_price = ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
          .run(cost, item.product_id, bid)
      }
      audit(bid, 'purchase.create', 'purchase', purchaseId, { reference: b.purchase_reference, total })
      return purchaseId
    })
    res.status(201).json({ purchaseId: tx() })
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.delete('/api/purchases/:id', requireRole(...PURCHASE_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('DELETE FROM purchases WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  res.json({ ok: true })
})

// ---------- expenses ----------
app.get('/api/expense-categories', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM expense_categories WHERE business_id = ? ORDER BY name').all(bid))
})
app.post('/api/expense-categories', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { name } = req.body
  if (!name?.trim()) return res.status(400).json({ error: 'Name required' })
  try {
    const r = db.prepare('INSERT INTO expense_categories (business_id, name) VALUES (?, ?)').run(bid, name.trim())
    res.status(201).json(db.prepare('SELECT * FROM expense_categories WHERE id = ?').get(Number(r.lastInsertRowid)))
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.get('/api/expenses', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM expenses WHERE business_id = ? ORDER BY expense_date DESC').all(bid))
})
app.post('/api/expenses', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.description?.trim() || !(Number(b.amount) > 0)) return res.status(400).json({ error: 'Description and a positive amount are required' })
  try { assertBranchBelongsToBusiness(b.branch_id, bid) } catch (e) { return res.status(400).json({ error: e.message }) }
  let categoryId = b.category_id || null
  if (typeof categoryId === 'string' && categoryId.startsWith('new:')) {
    const name = categoryId.slice(4)
    const r = db.prepare('INSERT OR IGNORE INTO expense_categories (business_id, name) VALUES (?, ?)').run(bid, name)
    categoryId = Number(r.lastInsertRowid) || db.prepare('SELECT id FROM expense_categories WHERE business_id = ? AND name = ?').get(bid, name).id
  }
  try { assertOptionalEntityBelongsToBusiness('expense_categories', categoryId, bid, 'Expense category') } catch (e) {
    return res.status(400).json({ error: e.message })
  }
  const r = db.prepare(
    `INSERT INTO expenses (business_id, branch_id, category_id, description, amount, payment_method, expense_date) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(bid, b.branch_id ?? null, categoryId, b.description.trim(), Number(b.amount), b.payment_method || 'cash', b.expense_date || new Date().toISOString().slice(0, 10))
  res.status(201).json(db.prepare('SELECT * FROM expenses WHERE id = ? AND business_id = ?').get(Number(r.lastInsertRowid), bid))
})
app.put('/api/expenses/:id', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  try { assertOptionalEntityBelongsToBusiness('expense_categories', b.category_id, bid, 'Expense category') } catch (e) {
    return res.status(400).json({ error: e.message })
  }
  const updated = db.prepare(
    `UPDATE expenses SET description = ?, category_id = ?, amount = ?, payment_method = ?, expense_date = ? WHERE id = ? AND business_id = ?`
  ).run(b.description, b.category_id || null, Number(b.amount), b.payment_method || 'cash', b.expense_date, req.params.id, bid)
  if (!updated.changes) return res.status(404).json({ error: 'Expense not found' })
  res.json(db.prepare('SELECT * FROM expenses WHERE id = ? AND business_id = ?').get(req.params.id, bid))
})
app.delete('/api/expenses/:id', requireRole(...OPS_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('DELETE FROM expenses WHERE id = ? AND business_id = ?').run(req.params.id, bid)
  res.json({ ok: true })
})

// ---------- employees ----------
app.get('/api/employees', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM business_members WHERE business_id = ? ORDER BY created_at').all(bid))
})
app.post('/api/employees', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.email?.trim()) return res.status(400).json({ error: 'Email is required' })
  const role = b.role || 'cashier'
  if (!ASSIGNABLE_ROLES.includes(role)) return res.status(400).json({ error: 'Invalid employee role' })
  try {
    const r = db.prepare('INSERT INTO business_members (business_id, email, full_name, role, status) VALUES (?, ?, ?, ?, ?)')
      .run(bid, b.email.trim(), b.full_name || null, role, 'invited')
    res.status(201).json(db.prepare('SELECT * FROM business_members WHERE id = ? AND business_id = ?').get(Number(r.lastInsertRowid), bid))
  } catch (e) { res.status(400).json({ error: e.message }) }
})
app.put('/api/employees/:id', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { role } = req.body
  if (!ASSIGNABLE_ROLES.includes(role)) return res.status(400).json({ error: 'Invalid employee role' })
  const m = db.prepare('SELECT * FROM business_members WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!m) return res.status(404).json({ error: 'Employee not found' })
  if (m.role === 'owner') return res.status(400).json({ error: 'The owner role cannot be changed' })
  db.prepare('UPDATE business_members SET role = ? WHERE id = ? AND business_id = ?').run(role, req.params.id, bid)
  res.json(db.prepare('SELECT * FROM business_members WHERE id = ? AND business_id = ?').get(req.params.id, bid))
})
app.post('/api/employees/:id/toggle-status', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const m = db.prepare('SELECT * FROM business_members WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!m) return res.status(404).json({ error: 'Employee not found' })
  if (m.role === 'owner') return res.status(400).json({ error: 'The owner cannot be suspended' })
  const next = m.status === 'active' ? 'suspended' : 'active' // invited members activate on first toggle
  db.prepare('UPDATE business_members SET status = ? WHERE id = ? AND business_id = ?').run(next, req.params.id, bid)
  res.json({ ok: true, status: next })
})

// ---------- branches ----------
app.get('/api/branches', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM branches WHERE business_id = ? ORDER BY created_at').all(bid).map(normBranch))
})
app.post('/api/branches', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  if (!b.name?.trim()) return res.status(400).json({ error: 'Branch name is required' })
  const count = db.prepare('SELECT COUNT(*) AS c FROM branches WHERE business_id = ?').get(bid).c
  const r = db.prepare('INSERT INTO branches (business_id, name, location, phone, is_default) VALUES (?, ?, ?, ?, ?)')
    .run(bid, b.name.trim(), b.location || null, b.phone || null, count === 0 ? 1 : 0)
  res.status(201).json(normBranch(db.prepare('SELECT * FROM branches WHERE id = ? AND business_id = ?').get(Number(r.lastInsertRowid), bid)))
})
app.put('/api/branches/:id', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  const updated = db.prepare('UPDATE branches SET name = ?, location = ?, phone = ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
    .run(b.name, b.location || null, b.phone || null, req.params.id, bid)
  if (!updated.changes) return res.status(404).json({ error: 'Branch not found' })
  res.json(normBranch(db.prepare('SELECT * FROM branches WHERE id = ? AND business_id = ?').get(req.params.id, bid)))
})
app.post('/api/branches/:id/toggle', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = db.prepare('SELECT * FROM branches WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!b) return res.status(404).json({ error: 'Branch not found' })
  if (bool(b.is_default)) return res.status(400).json({ error: 'The default branch cannot be deactivated' })
  db.prepare('UPDATE branches SET is_active = ? WHERE id = ? AND business_id = ?').run(bool(b.is_active) ? 0 : 1, req.params.id, bid)
  res.json({ ok: true })
})

// ---------- settings ----------
app.put('/api/settings/business', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body
  db.prepare(
    `UPDATE businesses SET name = ?, phone = ?, email = ?, location = ?, currency = ?, tax_pin = ?, receipt_footer = ?, allow_negative_stock = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(b.name, b.phone || null, b.email || null, b.location || null, b.currency || 'KES', b.tax_pin || null, b.receipt_footer || null, b.allow_negative_stock ? 1 : 0, bid)
  res.json(normBusiness(db.prepare('SELECT * FROM businesses WHERE id = ?').get(bid)))
})
app.put('/api/settings/profile', requireRole(...ADMIN_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { full_name, phone } = req.body
  db.prepare('UPDATE business_members SET full_name = ?, phone = ? WHERE business_id = ? AND role = ?')
    .run(full_name, phone || null, bid, 'owner')
  res.json({ ok: true })
})

// ---------- subscription & simulated M-Pesa ----------
app.get('/api/subscription', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const subscription = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(bid) ?? null
  const plan = subscription ? db.prepare('SELECT * FROM plans WHERE id = ?').get(subscription.plan_id) ?? null : null
  const payments = db.prepare(`
    SELECT id, business_id, subscription_id, plan_id, amount_kes, method, status,
      mpesa_checkout_request_id, mpesa_receipt_number, phone_number, idempotency_key,
      created_at, updated_at
    FROM payment_transactions WHERE business_id = ? ORDER BY created_at DESC LIMIT 20
  `).all(bid)
  res.json({ subscription, plan, payments })
})

// ---------- M-Pesa (Daraja) ----------
// Activation has ONE code path (completePayment) used by the verified callback
// and the development-only simulator. Production activates ONLY via callback.
function getDarajaSettings() {
  const environment = process.env.DARAJA_ENV
  if (environment && !['sandbox', 'production'].includes(environment)) {
    return { config: null, error: 'DARAJA_ENV must be either "sandbox" or "production".' }
  }
  if (environment === 'production') {
    return { config: null, error: 'Live Daraja payments are disabled in this phase.' }
  }

  const credentialNames = [
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
    'DARAJA_CALLBACK_URL',
  ]
  const hasCredentials = credentialNames.some((name) => Boolean(process.env[name]?.trim()))
  if (!hasCredentials) return { config: null, error: null }
  if (!environment) return { config: null, error: 'DARAJA_ENV is required when Daraja credentials are configured.' }

  const missing = [...credentialNames, 'DARAJA_CALLBACK_SECRET']
    .filter((name) => !process.env[name]?.trim())
  if (missing.length) {
    return { config: null, error: `Missing required Daraja configuration: ${missing.join(', ')}.` }
  }
  if (process.env.DARAJA_CALLBACK_SECRET.length < 32) {
    return { config: null, error: 'DARAJA_CALLBACK_SECRET must be at least 32 characters.' }
  }
  if (environment === 'sandbox' && process.env.DARAJA_SHORTCODE !== '174379') {
    return { config: null, error: 'Sandbox Daraja configuration must use shortcode 174379.' }
  }

  let callbackUrl
  try {
    callbackUrl = new URL(process.env.DARAJA_CALLBACK_URL)
  } catch {
    return { config: null, error: 'DARAJA_CALLBACK_URL must be a valid HTTPS URL.' }
  }
  if (callbackUrl.protocol !== 'https:') {
    return { config: null, error: 'DARAJA_CALLBACK_URL must use HTTPS.' }
  }
  callbackUrl.searchParams.set('secret', process.env.DARAJA_CALLBACK_SECRET)

  return {
    config: {
      environment,
      baseUrl: environment === 'production'
        ? 'https://api.safaricom.co.ke'
        : 'https://sandbox.safaricom.co.ke',
      consumerKey: process.env.DARAJA_CONSUMER_KEY,
      consumerSecret: process.env.DARAJA_CONSUMER_SECRET,
      shortcode: process.env.DARAJA_SHORTCODE,
      passkey: process.env.DARAJA_PASSKEY,
      callbackUrl: callbackUrl.toString(),
    },
    error: null,
  }
}

function matchesCallbackSecret(expected, provided) {
  if (typeof expected !== 'string' || typeof provided !== 'string') return false
  const expectedBuffer = Buffer.from(expected)
  const providedBuffer = Buffer.from(provided)
  return expectedBuffer.length === providedBuffer.length &&
    crypto.timingSafeEqual(expectedBuffer, providedBuffer)
}

// Idempotent activation: a completed payment never activates twice, so a
// replayed callback cannot extend the subscription period again.
function completePayment(checkoutRequestId, receipt, amount, rawCallback = null) {
  const tx = db.transaction(() => {
    const payment = db.prepare('SELECT * FROM payment_transactions WHERE mpesa_checkout_request_id = ?').get(checkoutRequestId)
    if (!payment) return { ok: false, error: 'Unknown checkout request' }
    if (payment.status === 'completed') return { ok: true, deduplicated: true }
    if (payment.status === 'failed') return { ok: false, error: 'Payment already marked failed' }
    if (!['pending', 'processing'].includes(payment.status)) {
      return { ok: false, error: 'Payment is not awaiting confirmation' }
    }
    if (!Number.isSafeInteger(amount) || amount !== Number(payment.amount_kes)) {
      db.prepare("UPDATE payment_transactions SET status = 'failed', raw_callback = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'processing')")
        .run(rawCallback ? JSON.stringify(rawCallback) : null, payment.id)
      audit(payment.business_id, 'subscription.callback_amount_mismatch', 'payment_transactions', payment.id, {
        expected: payment.amount_kes,
        received: amount,
      })
      return { ok: false, error: 'Payment amount mismatch' }
    }
    if (typeof receipt !== 'string' || !receipt.trim()) {
      return { ok: false, error: 'Missing M-Pesa receipt number' }
    }
    const duplicateReceipt = db.prepare(
      'SELECT id FROM payment_transactions WHERE mpesa_receipt_number = ? AND id != ?'
    ).get(receipt.trim(), payment.id)
    if (duplicateReceipt) return { ok: false, error: 'M-Pesa receipt has already been used' }
    if (!payment.business_id || !payment.subscription_id || !payment.plan_id) {
      return { ok: false, error: 'Payment business, subscription, or plan is invalid' }
    }

    const subscription = db.prepare('SELECT id FROM subscriptions WHERE id = ? AND business_id = ?')
      .get(payment.subscription_id, payment.business_id)
    if (!subscription) return { ok: false, error: 'Subscription not found for payment' }
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(payment.plan_id)
    if (!plan) return { ok: false, error: 'Plan not found for payment' }

    const now = new Date()
    const end = new Date(now)
    end.setMonth(end.getMonth() + 1)
    const updatedPayment = db.prepare(
      "UPDATE payment_transactions SET status = 'completed', mpesa_receipt_number = ?, raw_callback = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'processing')"
    ).run(receipt.trim(), rawCallback ? JSON.stringify(rawCallback) : null, payment.id)
    if (updatedPayment.changes !== 1) {
      const current = db.prepare('SELECT status FROM payment_transactions WHERE id = ?').get(payment.id)
      if (current?.status === 'completed') return { ok: true, deduplicated: true }
      return { ok: false, error: 'Payment state changed before completion' }
    }

    const updatedSubscription = db.prepare(
      "UPDATE subscriptions SET plan_id = ?, status = 'active', current_period_start = ?, current_period_end = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ?"
    ).run(payment.plan_id, now.toISOString(), end.toISOString(), payment.subscription_id, payment.business_id)
    if (updatedSubscription.changes !== 1) throw new Error('Subscription update failed during payment completion')

    notify(payment.business_id, 'payment_confirmation', 'Subscription payment confirmed',
      `M-Pesa receipt ${receipt.trim()} — your ${plan.name} plan is active until ${end.toLocaleDateString('en-KE')}.`)
    audit(payment.business_id, 'subscription.pay', 'subscription', payment.subscription_id, { plan: plan.name, receipt: receipt.trim() })
    return { ok: true }
  })
  return tx.immediate()
}

async function darajaAccessToken(config) {
  const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64')
  const tokenRes = await fetch(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!tokenRes.ok) throw new Error(`Daraja OAuth failed (${tokenRes.status})`)
  const token = await tokenRes.json()
  if (typeof token.access_token !== 'string' || !token.access_token) {
    throw new Error('Daraja authentication failed')
  }
  return token.access_token
}

async function darajaStkPush({ config, phone, amount, accountReference, description }) {
  const accessToken = await darajaAccessToken(config)
  const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14)
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64')
  const response = await fetch(`${config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: 'CustomerPayBillOnline',
      Amount: Math.max(1, Math.round(amount)),
      PartyA: phone,
      PartyB: config.shortcode,
      PhoneNumber: phone,
      CallBackURL: config.callbackUrl,
      AccountReference: accountReference,
      TransactionDesc: description,
    }),
  })
  if (!response.ok) throw new Error(`Daraja STK Push failed (${response.status})`)
  const result = await response.json()
  if (String(result.ResponseCode) !== '0') {
    throw new Error('Daraja rejected the STK Push request')
  }
  return result
}

async function queryDarajaPayment(checkoutRequestId, config) {
  const accessToken = await darajaAccessToken(config)
  const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14)
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64')
  const queryRes = await fetch(`${config.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  })
  if (!queryRes.ok) throw new Error(`Daraja STK query failed (${queryRes.status})`)
  const result = await queryRes.json()
  const validResultCode = typeof result.ResultCode === 'number' ||
    (typeof result.ResultCode === 'string' && /^-?\d+$/.test(result.ResultCode.trim()))
  const resultCode = Number(result.ResultCode)
  if (String(result.ResponseCode) !== '0' || !validResultCode || !Number.isSafeInteger(resultCode)) return null
  return resultCode
}

app.post('/api/subscription/pay', requireRole(...ADMIN_ROLES), async (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { planId, phoneNumber } = req.body
  const phone = String(phoneNumber ?? '').replace(/[\s-]/g, '')
  if (!/^(\+?254|0)7\d{8}$/.test(phone)) {
    return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa number, e.g. 0712345678' })
  }
  const normalizedPhone = (phone.startsWith('0') ? '254' + phone.slice(1) : phone).replace(/^\+/, '')
  const plan = db.prepare('SELECT * FROM plans WHERE id = ? AND is_active = 1').get(planId)
  if (!plan) return res.status(404).json({ error: 'Plan not found' })
  const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(bid)
  if (!sub) return res.status(404).json({ error: 'No subscription found' })

  let idempotencyKey = `${bid}:${plan.id}:${phone}:${Math.floor(Date.now() / 600000)}`
  const existing = db.prepare('SELECT * FROM payment_transactions WHERE idempotency_key = ?').get(idempotencyKey)
  if (existing && (existing.status === 'pending' || existing.status === 'processing')) {
    return res.json({ paymentId: existing.id, checkoutRequestId: existing.mpesa_checkout_request_id, deduplicated: true })
  }
  // Previous attempt for this window settled — allow a fresh attempt with a new key.
  if (existing) idempotencyKey = `${idempotencyKey}:${Date.now()}`

  const { config: darajaConfig, error: configError } = getDarajaSettings()
  if (configError) return res.status(503).json({ error: configError })

  // 1) Real Daraja STK Push when credentials are configured.
  if (darajaConfig) {
    const r = db.prepare(
      `INSERT INTO payment_transactions (business_id, subscription_id, plan_id, amount_kes, method, status, phone_number, idempotency_key)
       VALUES (?, ?, ?, ?, 'mpesa', 'pending', ?, ?)`
    ).run(bid, sub.id, plan.id, plan.monthly_price_kes, phone, idempotencyKey)
    const paymentId = Number(r.lastInsertRowid)
    try {
      const stk = await darajaStkPush({
        config: darajaConfig,
        phone: normalizedPhone,
        amount: plan.monthly_price_kes,
        accountReference: 'HESABUHELA',
        description: `${plan.name} plan subscription`,
      })
      if (typeof stk.CheckoutRequestID !== 'string' || !stk.CheckoutRequestID ||
        typeof stk.MerchantRequestID !== 'string' || !stk.MerchantRequestID) {
        throw new Error('Daraja response omitted request identifiers')
      }
      const saved = db.prepare(
        "UPDATE payment_transactions SET status = 'processing', mpesa_checkout_request_id = ?, mpesa_merchant_request_id = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ? AND status = 'pending'"
      ).run(stk.CheckoutRequestID, stk.MerchantRequestID, paymentId, bid)
      if (saved.changes !== 1) throw new Error('Could not save M-Pesa checkout request')
      return res.status(202).json({ paymentId, checkoutRequestId: stk.CheckoutRequestID, simulated: false })
    } catch {
      db.prepare("UPDATE payment_transactions SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND business_id = ? AND status = 'pending'")
        .run(paymentId, bid)
      console.error('Daraja STK Push request failed')
      return res.status(502).json({ error: 'Could not start M-Pesa payment. Please try again.' })
    }
  }

  // 2) Production without credentials: refuse. Simulated activation must never
  //    be reachable from a public deployment.
  if (process.env.NODE_ENV === 'production') {
    return res.status(501).json({ error: 'M-Pesa payments are not configured on this server. Set the DARAJA_* environment variables.' })
  }

  // 3) Development-only simulator (explicitly disabled in production above).
  const checkoutId = 'ws_CO_' + Math.random().toString(36).slice(2, 12)
  const r = db.prepare(
    `INSERT INTO payment_transactions (business_id, subscription_id, plan_id, amount_kes, method, status, mpesa_checkout_request_id, phone_number, idempotency_key)
     VALUES (?, ?, ?, ?, 'mpesa', 'processing', ?, ?, ?)`
  ).run(bid, sub.id, plan.id, plan.monthly_price_kes, checkoutId, phone, idempotencyKey)
  const paymentId = Number(r.lastInsertRowid)
  const delay = Number(process.env.MPESA_SIM_DELAY_MS ?? 2500)
  setTimeout(() => {
    try {
      completePayment(checkoutId, 'Q' + Math.random().toString(36).slice(2, 10).toUpperCase(), Number(plan.monthly_price_kes))
    } catch (e) {
      console.error('simulated callback failed:', e)
    }
  }, delay)
  res.status(202).json({ paymentId, checkoutRequestId: checkoutId, simulated: true })
})

// Daraja callback: authenticate the configured shared secret and validate all
// success fields before atomically completing a payment.
app.post('/api/subscription/mpesa/callback', async (req, res) => {
  const secret = process.env.DARAJA_CALLBACK_SECRET
  if (typeof secret !== 'string' || secret.length < 32) {
    return res.status(503).json({ ResultCode: 1, ResultDesc: 'Payment callback verification is not configured' })
  }
  if (!matchesCallbackSecret(secret, req.query.secret)) {
    return res.status(401).json({ ResultCode: 1, ResultDesc: 'Invalid callback secret' })
  }
  const { config: darajaConfig, error: configError } = getDarajaSettings()
  if (configError || (process.env.NODE_ENV === 'production' && !darajaConfig)) {
    return res.status(503).json({ ResultCode: 1, ResultDesc: configError || 'Daraja verification is not configured' })
  }
  const body = req.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback payload' })
  }
  const cb = body?.Body?.stkCallback ?? body?.stkCallback ?? body
  if (!cb || typeof cb !== 'object' || Array.isArray(cb)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback payload' })
  }
  const checkoutId = typeof cb.CheckoutRequestID === 'string' ? cb.CheckoutRequestID.trim() : ''
  const validResultCode = typeof cb.ResultCode === 'number' ||
    (typeof cb.ResultCode === 'string' && /^-?\d+$/.test(cb.ResultCode.trim()))
  const resultCode = Number(cb.ResultCode)
  if (!checkoutId) return res.status(400).json({ ResultCode: 1, ResultDesc: 'Missing CheckoutRequestID' })
  if (!validResultCode || !Number.isSafeInteger(resultCode)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid ResultCode' })
  }

  const payment = db.prepare('SELECT * FROM payment_transactions WHERE mpesa_checkout_request_id = ?').get(checkoutId)
  if (!payment) return res.status(404).json({ ResultCode: 1, ResultDesc: 'Unknown checkout request' })
  const merchantRequestId = typeof cb.MerchantRequestID === 'string' ? cb.MerchantRequestID.trim() : ''
  if ((payment.mpesa_merchant_request_id && payment.mpesa_merchant_request_id !== merchantRequestId) ||
    (darajaConfig && (!merchantRequestId || !payment.mpesa_merchant_request_id))) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'M-Pesa request identifiers do not match' })
  }
  if (payment.status === 'completed' || payment.status === 'failed') {
    return res.json({ ResultCode: 0, ResultDesc: 'Already processed' })
  }
  if (!['pending', 'processing'].includes(payment.status)) {
    return res.status(409).json({ ResultCode: 1, ResultDesc: 'Payment is not awaiting confirmation' })
  }

  if (darajaConfig) {
    try {
      const verifiedResultCode = await queryDarajaPayment(checkoutId, darajaConfig)
      if (verifiedResultCode !== resultCode) {
        return res.status(503).json({ ResultCode: 1, ResultDesc: 'Daraja has not confirmed this payment result' })
      }
    } catch {
      console.error('Daraja payment verification failed')
      return res.status(503).json({ ResultCode: 1, ResultDesc: 'Could not verify payment with Daraja' })
    }
  }

  if (resultCode !== 0) {
    db.prepare("UPDATE payment_transactions SET status = 'failed', raw_callback = ?, updated_at = datetime('now') WHERE id = ? AND status IN ('pending', 'processing')")
      .run(JSON.stringify(body), payment.id)
    return res.json({ ResultCode: 0, ResultDesc: 'Failure recorded' })
  }

  const items = cb.CallbackMetadata?.Item
  if (!Array.isArray(items)) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Missing callback metadata' })
  }
  const amountValue = items.find((item) => item?.Name === 'Amount')?.Value
  const receiptValue = items.find((item) => item?.Name === 'MpesaReceiptNumber')?.Value
  const validAmount = typeof amountValue === 'number' ||
    (typeof amountValue === 'string' && amountValue.trim() !== '')
  const amount = Number(amountValue)
  const receipt = typeof receiptValue === 'string' ? receiptValue.trim() : ''
  if (!validAmount || !Number.isSafeInteger(amount) || amount <= 0 || !receipt) {
    return res.status(400).json({ ResultCode: 1, ResultDesc: 'Missing or invalid amount or M-Pesa receipt number' })
  }
  if (amount !== Number(payment.amount_kes)) {
    const mismatch = completePayment(checkoutId, receipt, amount, body)
    if (mismatch.error === 'Payment amount mismatch') {
      return res.json({ ResultCode: 0, ResultDesc: 'Amount mismatch recorded' })
    }
    if (!mismatch.ok) return res.status(409).json({ ResultCode: 1, ResultDesc: mismatch.error })
  }
  const out = completePayment(checkoutId, receipt, amount, body)
  if (out.error === 'Payment amount mismatch') {
    return res.json({ ResultCode: 0, ResultDesc: 'Amount mismatch recorded' })
  }
  if (!out.ok) return res.status(409).json({ ResultCode: 1, ResultDesc: out.error })
  res.json({ ResultCode: 0, ResultDesc: 'Confirmation received.' })
})

app.get('/api/notifications', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  res.json(db.prepare('SELECT * FROM notifications WHERE business_id = ? ORDER BY created_at DESC LIMIT 20').all(bid).map(normNotification))
})
app.post('/api/notifications/read-all', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  db.prepare('UPDATE notifications SET is_read = 1 WHERE business_id = ? AND is_read = 0').run(bid)
  res.json({ ok: true })
})

// ---------- inventory transfers (branch → branch) ----------
app.get('/api/inventory/transfers', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const rows = db.prepare(`
    SELECT t.*, p.name AS product_name, p.sku,
           fb.name AS from_branch_name, tb.name AS to_branch_name
    FROM inventory_transfers t
    JOIN products p ON p.id = t.product_id
    JOIN branches fb ON fb.id = t.from_branch_id
    JOIN branches tb ON tb.id = t.to_branch_id
    WHERE t.business_id = ?
    ORDER BY t.created_at DESC LIMIT 100
  `).all(bid)
  res.json(rows)
})

app.post('/api/inventory/transfer', requireRole(...CATALOG_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const { productId, fromBranchId, toBranchId, quantity, notes } = req.body
  const qty = Number(quantity)
  const fromId = Number(fromBranchId), toId = Number(toBranchId), prodId = Number(productId)
  if (!(qty > 0) || !Number.isInteger(qty)) return res.status(400).json({ error: 'Quantity must be a positive whole number' })
  if (!prodId || !fromId || !toId) return res.status(400).json({ error: 'Product and both branches are required' })
  if (fromId === toId) return res.status(400).json({ error: 'Source and destination branches must differ' })

  try {
    const tx = db.transaction(() => {
      const product = db.prepare('SELECT * FROM products WHERE id = ? AND business_id = ?').get(prodId, bid)
      if (!product) throw new Error('Product not found')
      const fb = db.prepare('SELECT * FROM branches WHERE id = ? AND business_id = ?').get(fromId, bid)
      const tb = db.prepare('SELECT * FROM branches WHERE id = ? AND business_id = ?').get(toId, bid)
      if (!fb || !tb) throw new Error('Branch not found')
      const src = db.prepare('SELECT quantity FROM branch_stock WHERE branch_id = ? AND product_id = ?').get(fromId, prodId)
      const available = src ? Number(src.quantity) : 0
      if (available < qty) throw new Error(`Insufficient stock at ${fb.name}: only ${available} available`)

      const t = db.prepare('INSERT INTO inventory_transfers (business_id, product_id, from_branch_id, to_branch_id, quantity, notes) VALUES (?, ?, ?, ?, ?, ?)')
        .run(bid, prodId, fromId, toId, qty, notes || null)
      const transferId = Number(t.lastInsertRowid)
      // Two ledger movements + branch book updates, all in one transaction.
      recordStockMovement(bid, fromId, prodId, 'transfer_out', qty, 'transfer', transferId, notes || `Transfer to ${tb.name}`)
      recordStockMovement(bid, toId, prodId, 'transfer_in', qty, 'transfer', transferId, notes || `Transfer from ${fb.name}`)
      audit(bid, 'inventory.transfer', 'inventory_transfers', transferId, { product: product.name, from: fb.name, to: tb.name, qty })
      return transferId
    })
    const transferId = tx()
    res.status(201).json({ transferId })
  } catch (e) {
    res.status(400).json({ error: e.message })
  }
})

// ---------- dashboard ----------
app.get('/api/dashboard', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const range = req.query.range || '7d'
  const now = new Date()
  const start = new Date(now)
  if (range === 'today') start.setHours(0, 0, 0, 0)
  else if (range === '7d') start.setDate(now.getDate() - 7)
  else start.setDate(now.getDate() - 30)
  const startISO = start.toISOString()

  const branchId = req.query.branchId ? Number(req.query.branchId) : null
  let sales = db.prepare('SELECT * FROM sales WHERE business_id = ? AND sale_date >= ? AND status != ? ORDER BY sale_date DESC').all(bid, startISO, 'voided')
  if (branchId) sales = sales.filter((x) => Number(x.branch_id) === branchId)
  const todayStr = now.toISOString().slice(0, 10)
  const todaySales = sales.filter((s) => s.sale_date.slice(0, 10) === todayStr).reduce((s, x) => s + Number(x.total), 0)
  const totalRevenue = sales.reduce((s, x) => s + Number(x.total), 0)

  let grossProfit = 0
  const bestMap = new Map()
  if (sales.length) {
    const items = db.prepare(`SELECT * FROM sale_items WHERE sale_id IN (${sales.map(() => '?').join(',')})`).all(...sales.map((s) => s.id))
    for (const it of items) {
      grossProfit += Number(it.quantity) * (Number(it.unit_price) - Number(it.cost_price))
      const cur = bestMap.get(it.product_name) ?? { name: it.product_name, qty: 0, revenue: 0 }
      cur.qty += Number(it.quantity)
      cur.revenue += Number(it.line_total)
      bestMap.set(it.product_name, cur)
    }
  }

  const products = db.prepare('SELECT * FROM products WHERE business_id = ?').all(bid)
  const inventoryValue = products.reduce((s, p) => s + Number(p.stock_quantity) * Number(p.cost_price), 0)
  const lowStockCount = products.filter((p) => bool(p.is_active) && Number(p.stock_quantity) <= Number(p.min_stock_level)).length
  const outstandingCredit = db.prepare('SELECT COALESCE(SUM(outstanding_balance), 0) AS t FROM customers WHERE business_id = ?').get(bid).t
  const totalExpenses = branchId
    ? db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM expenses WHERE business_id = ? AND expense_date >= ? AND branch_id = ?').get(bid, startISO.slice(0, 10), branchId).t
    : db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM expenses WHERE business_id = ? AND expense_date >= ?').get(bid, startISO.slice(0, 10)).t

  const days = range === 'today' ? 1 : range === '7d' ? 7 : 30
  const dailySeries = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(now.getDate() - i)
    const key = d.toISOString().slice(0, 10)
    const rev = sales.filter((s) => s.sale_date.slice(0, 10) === key).reduce((s, x) => s + Number(x.total), 0)
    dailySeries.push({ date: key, revenue: rev, profit: 0 })
  }

  res.json({
    todaySales, totalRevenue, grossProfit,
    totalProducts: products.filter((p) => bool(p.is_active)).length,
    lowStockCount, inventoryValue, outstandingCredit, totalExpenses,
    recentSales: sales.slice(0, 8).map((s) => ({ id: s.id, receipt_number: s.receipt_number, total: Number(s.total), sale_date: s.sale_date, payment_status: s.payment_status })),
    bestSellers: [...bestMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 5),
    dailySeries,
  })
})

// ---------- reports ----------
app.get('/api/reports', (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const from = req.query.from || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
  const to = req.query.to || new Date().toISOString().slice(0, 10)

  const branchId = req.query.branchId ? Number(req.query.branchId) : null
  let sales = db.prepare('SELECT * FROM sales WHERE business_id = ? AND sale_date >= ? AND sale_date <= ? AND status != ?')
    .all(bid, `${from}T00:00:00`, `${to}T23:59:59`, 'voided')
  if (branchId) sales = sales.filter((x) => Number(x.branch_id) === branchId)
  const revenue = sales.reduce((s, x) => s + Number(x.total), 0)

  let cogs = 0
  const perfMap = new Map()
  const soldByProduct = new Map()
  if (sales.length) {
    const items = db.prepare(`SELECT * FROM sale_items WHERE sale_id IN (${sales.map(() => '?').join(',')})`).all(...sales.map((s) => s.id))
    for (const it of items) {
      cogs += Number(it.quantity) * Number(it.cost_price)
      const cur = perfMap.get(it.product_name) ?? { name: it.product_name, qty: 0, revenue: 0, profit: 0 }
      cur.qty += Number(it.quantity)
      cur.revenue += Number(it.line_total)
      cur.profit += Number(it.quantity) * (Number(it.unit_price) - Number(it.cost_price))
      perfMap.set(it.product_name, cur)
      soldByProduct.set(it.product_id, (soldByProduct.get(it.product_id) ?? 0) + Number(it.quantity))
    }
  }

  const expenses = branchId
    ? db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM expenses WHERE business_id = ? AND expense_date >= ? AND expense_date <= ? AND branch_id = ?').get(bid, from, to, branchId).t
    : db.prepare('SELECT COALESCE(SUM(amount), 0) AS t FROM expenses WHERE business_id = ? AND expense_date >= ? AND expense_date <= ?').get(bid, from, to).t
  const grossProfit = revenue - cogs

  const daily = []
  const start = new Date(from), end = new Date(to)
  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    const key = d.toISOString().slice(0, 10)
    const rev = sales.filter((s) => s.sale_date.slice(0, 10) === key).reduce((s, x) => s + Number(x.total), 0)
    daily.push({ date: key, revenue: rev, profit: 0 })
  }

  const products = db.prepare('SELECT * FROM products WHERE business_id = ? AND is_active = 1').all(bid)
  const inventoryVal = products.reduce((s, p) => s + Number(p.stock_quantity) * Number(p.cost_price), 0)
  const slowMovers = products
    .map((p) => ({ name: p.name, stock: Number(p.stock_quantity), sold: soldByProduct.get(p.id) ?? 0 }))
    .sort((a, b) => a.sold - b.sold).slice(0, 8)
  const creditTotal = db.prepare('SELECT COALESCE(SUM(outstanding_balance), 0) AS t FROM customers WHERE business_id = ?').get(bid).t
  const supplierSpend = db.prepare('SELECT COALESCE(SUM(total_amount), 0) AS t FROM purchases WHERE business_id = ? AND created_at >= ? AND created_at <= ?').get(bid, `${from}T00:00:00`, `${to}T23:59:59`).t

  res.json({
    pnl: { revenue, cogs, grossProfit, expenses, netProfit: grossProfit - expenses },
    daily,
    productPerf: [...perfMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
    slowMovers, inventoryVal, creditTotal, supplierSpend,
  })
})

// ---------- serve built frontend in production ----------
const distDir = path.join(__dirname, '..', 'dist')
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir))
  app.get(/.*/, (_req, res) => res.sendFile(path.join(distDir, 'index.html')))
}

app.use((err, _req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: 'Internal server error' })
})

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
if (isMainModule) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HESABU HELA API listening on http://0.0.0.0:${PORT}`)
  })
}

export { app }
