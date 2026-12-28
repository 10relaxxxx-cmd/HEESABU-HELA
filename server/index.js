// HELATRAK API server — Express with provider-specific database access.
// All financial and inventory operations are transactional and computed
// server-side. The frontend never dictates totals or stock quantities.

import { AUTH_PROVIDER } from './auth-provider.js'
import express from 'express'
import cors from 'cors'
import { getCorsOrigins, isCorsOriginAllowed } from './cors-config.js'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import { assertActiveDatabaseProvider, resolveDatabaseProvider } from './db-provider.js'
import { createSmtpMailer, getSmtpConfig } from './email-smtp.js'
import { EMAIL_OTP_RESEND_SECONDS, sendRegistrationOtp, sendResentOtp } from './registration-otp.js'
import { createGoogleOAuthService, getGoogleOAuthConfig } from './google-oauth.js'
import { googleCallbackRedirect } from './google-redirect.js'
import { createGoogleOnboardingGuard } from './google-onboarding-guard.js'
import {
  createGoogleRegistrationState,
  GOOGLE_REGISTRATION_STATE_TTL_MS,
  readGoogleRegistrationState,
} from './google-registration-state.js'
import { createMariaDbDatabase } from './mariadb/database.js'
import { createMariaDbAuth, GOOGLE_ONBOARDING_BUSINESS_NAME } from './mariadb/auth.js'
import { createMariaDbBusinessRouter } from './mariadb/business-api.js'
import { mountFrontendServing, resolveFrontendDirectory } from './frontend-serving.js'
import { LEGACY_TRIAL_DURATION_MS, TRIAL_DURATION_MS } from './subscription-policy.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
const PORT = process.env.PORT || 3001
const corsOrigins = getCorsOrigins()
const DB_PROVIDER = resolveDatabaseProvider()
const emailDelivery = createSmtpMailer()
assertActiveDatabaseProvider(DB_PROVIDER)

let db = null
let getBusiness = () => null
let businessId = () => null
let audit = () => { throw new Error('SQLite audit is unavailable for the configured database provider.') }
let runWithContext = (_context, callback) => callback()
let mariaDbDatabase = null
let mariaDbAuth = null
let googleOAuthConfig = null
let googleOAuthService = null
let googleOAuthClient = null

if (DB_PROVIDER === 'sqlite') {
  const sqliteRuntime = await import('./db.js')
  db = sqliteRuntime.db
  getBusiness = sqliteRuntime.getBusiness
  businessId = sqliteRuntime.businessId
  audit = sqliteRuntime.audit
  runWithContext = sqliteRuntime.runWithContext
  const { seedIfEmpty } = await import('./seed.js')
  if (AUTH_PROVIDER === 'express') seedIfEmpty()
} else {
  assertEmailOtpConfiguration()
  googleOAuthConfig = getGoogleOAuthConfig(process.env)
  if (googleOAuthConfig) {
    googleOAuthClient = new OAuth2Client(
      googleOAuthConfig.clientId,
      googleOAuthConfig.clientSecret,
      googleOAuthConfig.redirectUri
    )
  }
  mariaDbDatabase = createMariaDbDatabase()
  try {
    await mariaDbDatabase.check()
  } catch (error) {
    try {
      await mariaDbDatabase.close()
    } catch (closeError) {
      throw new AggregateError([error, closeError], 'MariaDB startup failed and the pool could not be closed', {
        cause: error,
      })
    }
    throw error
  }
  mariaDbAuth = createMariaDbAuth(mariaDbDatabase)
  if (googleOAuthConfig) {
    googleOAuthService = createGoogleOAuthService({
      auth: mariaDbAuth,
      client: googleOAuthClient,
      config: googleOAuthConfig,
    })
  }
}

function redactSensitiveQueryParams(value) {
  return String(value).replace(/([?&][^=?&#\s]*secret[^=?&#\s]*=)[^&#\s]*/gi, '$1[REDACTED]')
}

app.use(cors({
  origin(origin, callback) {
    callback(null, isCorsOriginAllowed(origin, corsOrigins))
  },
  credentials: true,
}))
// Only receipt OCR accepts a larger (bounded) JSON body; all other routes keep their normal limit.
app.use('/api/assistant/scan', express.json({ limit: '3mb' }))
app.use(express.json())

const PUBLIC_PATHS = new Set([
  '/api/health', '/api/auth/register', '/api/auth/login', '/api/auth/verify-email',
  '/api/auth/resend-email-otp', '/api/plans', '/api/stats',
  '/api/auth/google/start', '/api/auth/google/callback', '/api/auth/google/session',
  '/api/auth/google/registration', '/api/auth/google/verify-email',
  '/api/auth/google/resend-email-otp', '/api/auth/google/onboarding',
  '/api/subscription/mpesa/callback',
])
function isApiRequest(req) {
  return /^\/api(?:\/|$)/i.test(req.path)
}

const GOOGLE_STATE_COOKIE = process.env.NODE_ENV === 'production'
  ? '__Host-hh_google_state'
  : 'hh_google_state'
const SESSION_COOKIE = process.env.NODE_ENV === 'production'
  ? '__Host-hh_session'
  : 'hh_session'
const GOOGLE_REGISTRATION_COOKIE = process.env.NODE_ENV === 'production'
  ? '__Host-hh_google_registration'
  : 'hh_google_registration'

function googleCookieOptions(maxAge) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge,
  }
}

function readCookie(req, name) {
  const header = req.headers.cookie
  if (typeof header !== 'string') return null
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(separator + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

function clearCookie(res, name) {
  res.clearCookie(name, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
  })
}

function assertEmailOtpConfiguration() {
  getSmtpConfig(process.env, { required: true })
  const { EMAIL_OTP_SECRET } = process.env
  if (typeof EMAIL_OTP_SECRET !== 'string' || EMAIL_OTP_SECRET.trim().length < 32) {
    throw new Error('MariaDB requires an EMAIL_OTP_SECRET of at least 32 characters.')
  }
}

function emailOtpHash(email, code) {
  return crypto.createHmac('sha256', process.env.EMAIL_OTP_SECRET)
    .update(`${email}\0${code}`)
    .digest('hex')
}

function createEmailOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0')
}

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

app.use(async (req, res, next) => {
  if (!isApiRequest(req) || PUBLIC_PATHS.has(req.path)) return next()
  const authorizationToken = bearerToken(req)
  const cookieToken = readCookie(req, SESSION_COOKIE)
  const token = authorizationToken || cookieToken
  if (!token) return res.status(401).json({ error: 'Authentication required.' })
  if (!authorizationToken && cookieToken && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const origin = req.get('Origin')
    if (!origin || !corsOrigins.has(origin)) {
      return res.status(403).json({ error: 'Cross-site request denied.' })
    }
  }
  try {
    const sess = DB_PROVIDER === 'mariadb'
      ? await mariaDbAuth.findSession(token)
      : db.prepare("SELECT * FROM sessions WHERE token_hash = ? AND julianday(expires_at) > julianday('now')")
        .get(sha256(token))
    if (!sess) return res.status(401).json({ error: 'Authentication required.' })
    req.session = sess
    if (DB_PROVIDER === 'sqlite') return runWithContext({ businessId: sess.business_id }, next)
    return next()
  } catch (error) {
    return next(error)
  }
})

// Resolve the caller's role in their business from the membership table.
async function resolveRole(req) {
  if (!req.session) return null
  if (DB_PROVIDER === 'mariadb') return mariaDbAuth.resolveRole(req.session)
  const user = db.prepare('SELECT email FROM users WHERE id = ?').get(req.session.user_id)
  if (!user) return null
  const m = db.prepare("SELECT role, status FROM business_members WHERE business_id = ? AND email = ?")
    .get(req.session.business_id, user.email)
  if (!m || m.status !== 'active') return null
  return m.role
}

// Every non-public API call must carry a valid session for the active provider.
app.use(async (req, res, next) => {
  if (!isApiRequest(req) || PUBLIC_PATHS.has(req.path)) return next()
  if (req.session) {
    try {
      const role = await resolveRole(req)
      if (!role) return res.status(403).json({ error: 'Your account has no active membership for this business.' })
      req.role = role
      return next()
    } catch (error) {
      return next(error)
    }
  }
  return res.status(401).json({ error: 'Authentication required.' })
})

if (DB_PROVIDER === 'mariadb') {
  app.use(createGoogleOnboardingGuard(mariaDbAuth))
}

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

function parseSubscriptionTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  const timestamp = value.trim()
  const normalized = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d{1,3})?$/.exec(timestamp)
    ? `${timestamp.replace(' ', 'T')}Z`
    : timestamp
  const parsed = Date.parse(normalized)
  return Number.isFinite(parsed) ? parsed : null
}

function calculateSubscriptionState(sub, now = Date.now()) {
  if (!sub) return { sub: null, restricted: true, reason: 'NO_SUBSCRIPTION' }

  let status = sub.status
  let reason = null
  const trialStart = parseSubscriptionTimestamp(sub.created_at)
  const trialEnd = parseSubscriptionTimestamp(sub.trial_ends_at)
  const periodStart = parseSubscriptionTimestamp(sub.current_period_start)
  const periodEnd = parseSubscriptionTimestamp(sub.current_period_end)

  if (status === 'trial') {
    const trialDuration = trialStart === null || trialEnd === null ? null : trialEnd - trialStart
    if (trialStart === null || trialEnd === null || trialStart > now ||
        ![TRIAL_DURATION_MS, LEGACY_TRIAL_DURATION_MS]
          .some((duration) => trialDuration !== null && Math.abs(trialDuration - duration) <= 2000)) {
      reason = 'TRIAL_INVALID'
    } else if (trialEnd <= now) {
      status = 'expired'
      reason = 'TRIAL_EXPIRED'
    }
  } else if (status === 'active') {
    if (periodStart === null || periodEnd === null || periodStart > now || periodEnd <= periodStart) {
      reason = 'SUBSCRIPTION_INVALID'
    } else if (periodEnd <= now) {
      status = 'expired'
      reason = 'SUBSCRIPTION_EXPIRED'
    }
  } else if (status === 'past_due') {
    reason = 'PAYMENT_OVERDUE'
  } else if (status === 'expired') {
    reason = trialEnd !== null && periodStart === null && periodEnd === null
      ? 'TRIAL_EXPIRED'
      : 'SUBSCRIPTION_EXPIRED'
  } else if (status === 'cancelled') {
    reason = 'SUBSCRIPTION_CANCELLED'
  } else {
    reason = 'SUBSCRIPTION_INACTIVE'
  }

  return { sub: status === sub.status ? sub : { ...sub, status }, restricted: reason !== null, reason }
}

function subscriptionState(bid, now = Date.now()) {
  const sub = db.prepare('SELECT * FROM subscriptions WHERE business_id = ?').get(bid)
  const state = calculateSubscriptionState(sub, now)
  if (sub && state.sub.status !== sub.status) {
    db.prepare("UPDATE subscriptions SET status = ?, updated_at = datetime('now') WHERE id = ?").run(state.sub.status, sub.id)
  }
  return state
}

async function mariaDbSubscriptionState(sub, now = Date.now()) {
  const state = calculateSubscriptionState(sub, now)
  if (sub && state.sub.status !== sub.status) {
    const updated = await mariaDbDatabase.execute(
      'UPDATE subscriptions SET status = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND status = ?',
      [state.sub.status, sub.id, sub.status]
    )
    if (updated.affectedRows !== 1) {
      const current = await mariaDbDatabase.select('SELECT * FROM subscriptions WHERE id = ? LIMIT 1', [sub.id])
      return calculateSubscriptionState(current[0] ?? null, now)
    }
  }
  return state
}

function subscriptionBlockDetails(reason) {
  const details = {
    NO_SUBSCRIPTION: ['SUBSCRIPTION_REQUIRED', 'This business needs a subscription before using business features.'],
    TRIAL_EXPIRED: ['SUBSCRIPTION_EXPIRED', 'Your 7-day trial has expired. Choose a plan to restore access.'],
    TRIAL_INVALID: ['SUBSCRIPTION_INVALID', 'Your trial dates could not be verified. Contact support or manage your subscription.'],
    SUBSCRIPTION_EXPIRED: ['SUBSCRIPTION_EXPIRED', 'Your subscription period has expired. Renew to restore access.'],
    SUBSCRIPTION_INVALID: ['SUBSCRIPTION_INVALID', 'Your subscription dates could not be verified. Contact support or manage your subscription.'],
    PAYMENT_OVERDUE: ['SUBSCRIPTION_PAST_DUE', 'Your subscription payment is overdue. Renew to restore access.'],
    SUBSCRIPTION_CANCELLED: ['SUBSCRIPTION_CANCELLED', 'Your subscription is cancelled. Choose a plan to restore access.'],
    SUBSCRIPTION_INACTIVE: ['SUBSCRIPTION_INACTIVE', 'Your subscription is not active. Choose a plan to restore access.'],
  }
  const [code, error] = details[reason] ?? details.SUBSCRIPTION_INACTIVE
  return { code, error, reason }
}

function isSubscriptionRecoveryRoute(req) {
  if (PUBLIC_PATHS.has(req.path)) return true
  if (req.method === 'POST' && req.path === '/api/auth/logout') return true
  if (req.method === 'POST' && req.path === '/api/auth/google/onboarding') return true
  if (req.method === 'GET' && (req.path === '/api/bootstrap' || req.path === '/api/subscription')) return true
  if (req.method === 'GET' && /^\/api\/subscription\/payments\/\d+$/.test(req.path)) return true
  if (req.method === 'POST' && req.path === '/api/subscription/pay') return true
  return req.path === '/api/support/tickets' || req.path.startsWith('/api/support/tickets/')
}

async function requireActiveSubscription(req, res, next) {
  const bid = DB_PROVIDER === 'mariadb' ? req.session?.business_id : businessId()
  if (!bid) return res.status(404).json({ error: 'No business found.' })
  let access
  if (DB_PROVIDER === 'mariadb') {
    try {
      const { subscription } = await mariaDbAuth.getSubscription(bid)
      access = await mariaDbSubscriptionState(subscription)
    } catch (error) {
      return next(error)
    }
  } else {
    access = subscriptionState(bid)
  }
  const { restricted, reason } = access
  if (restricted) {
    return res.status(403).json(subscriptionBlockDetails(reason))
  }
  next()
}

app.use(async (req, res, next) => {
  if (!isApiRequest(req) || isSubscriptionRecoveryRoute(req)) return next()
  const bid = DB_PROVIDER === 'mariadb' ? req.session?.business_id : businessId()
  if (!bid) return res.status(404).json({ error: 'No business found.' })
  let state
  if (DB_PROVIDER === 'mariadb') {
    try {
      const { subscription } = await mariaDbAuth.getSubscription(bid)
      state = await mariaDbSubscriptionState(subscription)
    } catch (error) {
      return next(error)
    }
  } else {
    state = subscriptionState(bid)
  }
  const { restricted, reason } = state
  if (restricted) return res.status(403).json(subscriptionBlockDetails(reason))
  next()
})

if (DB_PROVIDER === 'mariadb') {
  app.use(createMariaDbBusinessRouter({
    database: mariaDbDatabase,
    deliverSupportEmail: emailDelivery.send,
    supportEmail: process.env.SUPPORT_EMAIL,
  }))
  app.use('/api', (req, res, next) => {
    const requestPath = req.originalUrl.split('?')[0]
    if (
      requestPath === '/api/health'
      || (req.method === 'POST' && [
        '/api/auth/register', '/api/auth/login', '/api/auth/logout',
        '/api/auth/verify-email', '/api/auth/resend-email-otp',
        '/api/auth/google/start', '/api/auth/google/link/start', '/api/auth/google/onboarding',
        '/api/auth/google/verify-email', '/api/auth/google/resend-email-otp',
      ].includes(requestPath))
      || (req.method === 'GET' && [
        '/api/bootstrap', '/api/plans', '/api/subscription',
        '/api/auth/google/callback', '/api/auth/google/session',
        '/api/auth/google/registration',
      ].includes(requestPath))
    ) return next()
    return res.status(503).json({
      error: 'This API operation is not available with the configured MariaDB runtime.',
    })
  })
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
function recordStockMovement(bid, branchId, productId, type, qty, refType, refId, notes, reversalOfMovementId = null) {
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND business_id = ?').get(productId, bid)
  if (!product) throw new Error('Product not found')
  assertBranchBelongsToBusiness(branchId, bid)
  const biz = db.prepare('SELECT allow_negative_stock FROM businesses WHERE id = ?').get(bid)
  const prev = Number(product.stock_quantity)
  const delta = Math.abs(Number(qty))
  const decreasesStock = ['sold', 'damaged', 'transfer_out', 'purchase_reversal'].includes(type)
  const next = decreasesStock ? prev - delta : prev + delta
  if (next < 0 && (!bool(biz.allow_negative_stock) || type === 'purchase_reversal')) {
    throw new Error(`Insufficient stock for ${product.name}: would go negative`)
  }
  db.prepare('UPDATE products SET stock_quantity = ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
    .run(next, productId, bid)
  // Maintain per-branch book stock. Positive movements create the branch row;
  // negative movements only adjust rows that already exist (untracked branches
  // never go negative — transfers pre-check the source branch).
  if (branchId) {
    const signed = decreasesStock ? -delta : delta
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
    `INSERT INTO inventory_movements (
       business_id, branch_id, product_id, movement_type, quantity,
       previous_quantity, new_quantity, reference_type, reference_id,
       reversal_of_movement_id, notes
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    bid, branchId ?? null, productId, type, delta, prev, next,
    refType ?? null, refId ?? null,
    type === 'purchase_reversal' ? reversalOfMovementId : null,
    notes ?? null
  )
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
app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'helatrak-api' }))

// ---------- auth routes ----------
app.post('/api/auth/register', async (req, res, next) => {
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

  if (DB_PROVIDER === 'mariadb') {
    try {
      const code = createEmailOtp()
      const result = await mariaDbAuth.register({
        businessName,
        ownerName,
        email,
        phone,
        passwordHash: hashPassword(password),
        businessType,
        location,
        emailOtpHash: emailOtpHash(email, code),
      })
      if (result.kind === 'duplicate_email') {
        return res.status(409).json({
          code: 'EMAIL_ALREADY_REGISTERED',
          error: 'An account with this email already exists. Sign in instead.',
        })
      }
      if (result.kind === 'missing_plan') {
        return res.status(500).json({ error: 'No subscription plans are configured yet.' })
      }
      if (result.kind !== 'pending_verification') {
        return res.status(500).json({ error: 'Registration could not be completed.' })
      }
      const response = await sendRegistrationOtp({
        email,
        code,
        emailDelivery,
      })
      return res.status(response.status).json(response.body)
    } catch (error) {
      return next(error)
    }
  }

  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.' })
  }
  const trialPlan = db.prepare(
    "SELECT id FROM plans WHERE is_active = 1 ORDER BY CASE WHEN name IN ('Mwananchi Business', 'Business') THEN 0 ELSE 1 END, monthly_price_kes LIMIT 1"
  ).get()
  if (!trialPlan) return res.status(500).json({ error: 'No subscription plans are configured yet.' })

  const trialStartedAt = new Date().toISOString()
  const trialEndsAt = new Date(Date.parse(trialStartedAt) + TRIAL_DURATION_MS).toISOString()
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
    db.prepare("INSERT INTO subscriptions (business_id, plan_id, status, trial_ends_at, created_at) VALUES (?, ?, 'trial', ?, ?)")
      .run(newBid, trialPlan.id, trialEndsAt, trialStartedAt)
    db.prepare('INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)')
      .run(newBid, 'welcome', 'Welcome to HELATRAK', 'Your 7-day free trial has started. Add your products to begin selling.')
    token = createSession(u.lastInsertRowid, newBid)
    audit(newBid, 'auth.register', 'businesses', newBid, { email })
    return normBusiness(db.prepare('SELECT * FROM businesses WHERE id = ?').get(newBid))
  })()

  res.status(201).json({ token, business: created, trialStartedAt, trialEndsAt, plan: trialPlan })
})

app.post('/api/auth/verify-email', async (req, res, next) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const code = String(req.body?.code ?? '').trim()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter a valid email address and six-digit verification code.' })
  }
  if (DB_PROVIDER !== 'mariadb') {
    return res.status(404).json({ error: 'Email verification is unavailable for this authentication provider.' })
  }
  try {
    const result = await mariaDbAuth.verifyEmail({ email, codeHash: emailOtpHash(email, code) })
    if (result.kind === 'invalid_code' || result.kind === 'expired_code') {
      return res.status(400).json({ error: 'The verification code is invalid or expired.' })
    }
    if (result.kind === 'too_many_attempts') {
      return res.status(429).json({ error: 'Too many verification attempts. Request a new code.' })
    }
    if (result.kind !== 'authenticated') {
      return res.status(403).json({ error: 'No active business membership found for this account.' })
    }
    return res.json({ token: result.token, business: normBusiness(result.business) })
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/resend-email-otp', async (req, res, next) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' })
  }
  if (DB_PROVIDER !== 'mariadb') {
    return res.status(404).json({ error: 'Email verification is unavailable for this authentication provider.' })
  }
  try {
    const code = createEmailOtp()
    const result = await mariaDbAuth.resendEmailOtp({ email, codeHash: emailOtpHash(email, code) })
    if (result.kind === 'rate_limited') {
      return res.status(429).json({
        code: 'EMAIL_OTP_RATE_LIMITED',
        error: 'Please wait before requesting another verification code.',
        retryAfterSeconds: result.retryAfterSeconds ?? EMAIL_OTP_RESEND_SECONDS,
      })
    }
    if (result.shouldSend) {
      const response = await sendResentOtp({
        email,
        code,
        emailDelivery,
      })
      if (response.status !== 200) return res.status(response.status).json(response.body)
    }
    return res.json({ message: 'If this account needs verification, a code has been sent.' })
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/login', async (req, res, next) => {
  const identifier = String(req.body?.email ?? '').trim().toLowerCase()
  const email = identifier === 'admin' ? 'admin@helatrak.test' : identifier
  const password = String(req.body?.password ?? '')
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' })

  if (DB_PROVIDER === 'mariadb') {
    const wantedBusiness = req.body?.businessId ? Number(req.body.businessId) : null
    if (wantedBusiness !== null && (!Number.isSafeInteger(wantedBusiness) || wantedBusiness < 1)) {
      return res.status(403).json({ error: 'No active business membership found for this account.' })
    }
    try {
      const result = await mariaDbAuth.login({
        email,
        password,
        businessId: wantedBusiness,
        verifyPassword,
      })
      if (result.kind === 'invalid_credentials') {
        return res.status(401).json({ error: 'Incorrect email or password.' })
      }
      if (result.kind === 'email_unverified') {
        return res.status(403).json({
          code: 'EMAIL_VERIFICATION_REQUIRED',
          error: 'Verify your email address before signing in.',
        })
      }
      if (result.kind === 'no_membership') {
        return res.status(403).json({ error: 'No active business membership found for this account.' })
      }
      return res.json({ token: result.token, business: normBusiness(result.business) })
    } catch (error) {
      return next(error)
    }
  }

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

app.post('/api/auth/logout', async (req, res, next) => {
  if (DB_PROVIDER === 'mariadb') {
    try {
      await mariaDbAuth.logout(req.session)
      clearCookie(res, SESSION_COOKIE)
      return res.json({ ok: true })
    } catch (error) {
      return next(error)
    }
  }
  db.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ? AND business_id = ?')
    .run(req.session.id, req.session.user_id, req.session.business_id)
  clearCookie(res, SESSION_COOKIE)
  res.json({ ok: true })
})

function approvedGoogleFrontendOrigin(req) {
  const origin = req.get('Origin')
  return typeof origin === 'string' && corsOrigins.has(origin) ? origin : null
}

function unavailableGoogleAuth(res) {
  return res.status(503).json({ error: 'Google sign-in is not available right now.' })
}

app.post('/api/auth/google/start', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb' || !googleOAuthService) return unavailableGoogleAuth(res)
  const frontendOrigin = approvedGoogleFrontendOrigin(req)
  if (!frontendOrigin) return res.status(403).json({ error: 'Google sign-in could not be started.' })

  const intent = req.body?.intent
  if (intent !== 'register' && intent !== 'login') {
    return res.status(400).json({ error: 'Choose a valid Google sign-in option.' })
  }

  try {
    const flow = await googleOAuthService.start({ intent, frontendOrigin })
    res.cookie(GOOGLE_STATE_COOKIE, flow.state, googleCookieOptions(10 * 60 * 1000))
    return res.json({ authorizationUrl: flow.authorizationUrl })
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/google/link/start', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb' || !googleOAuthService) return unavailableGoogleAuth(res)
  const frontendOrigin = approvedGoogleFrontendOrigin(req)
  if (!frontendOrigin || !req.session) {
    return res.status(403).json({ error: 'Google account linking could not be started.' })
  }

  try {
    const flow = await googleOAuthService.start({
      intent: 'link',
      userId: req.session.user_id,
      sessionId: req.session.id,
      frontendOrigin,
    })
    res.cookie(GOOGLE_STATE_COOKIE, flow.state, googleCookieOptions(10 * 60 * 1000))
    return res.json({ authorizationUrl: flow.authorizationUrl })
  } catch (error) {
    return next(error)
  }
})

app.get('/api/auth/google/callback', async (req, res) => {
  const cookieState = readCookie(req, GOOGLE_STATE_COOKIE)
  clearCookie(res, GOOGLE_STATE_COOKIE)
  if (DB_PROVIDER !== 'mariadb' || !googleOAuthService) {
    return res.redirect(googleCallbackRedirect({ kind: 'failed' }, corsOrigins))
  }

  try {
    const result = await googleOAuthService.complete({
      state: typeof req.query.state === 'string' ? req.query.state : '',
      cookieState,
      code: typeof req.query.code === 'string' ? req.query.code : '',
      providerError: typeof req.query.error === 'string' ? req.query.error : '',
    })
    if (result.kind === 'pending_registration') {
      clearCookie(res, SESSION_COOKIE)
      res.cookie(
        GOOGLE_REGISTRATION_COOKIE,
        createGoogleRegistrationState({
          userId: result.userId,
          secret: process.env.EMAIL_OTP_SECRET,
        }),
        googleCookieOptions(GOOGLE_REGISTRATION_STATE_TTL_MS)
      )
      return res.redirect(googleCallbackRedirect(result, corsOrigins))
    }
    if (result.kind === 'authenticated') {
      clearCookie(res, GOOGLE_REGISTRATION_COOKIE)
      res.cookie(SESSION_COOKIE, result.token, googleCookieOptions(30 * 24 * 60 * 60 * 1000))
      return res.redirect(googleCallbackRedirect(result, corsOrigins))
    }
    if (result.kind === 'linked' || result.kind === 'already_linked') {
      clearCookie(res, GOOGLE_REGISTRATION_COOKIE)
      return res.redirect(googleCallbackRedirect(result, corsOrigins))
    }
    return res.redirect(googleCallbackRedirect(result, corsOrigins))
  } catch {
    console.error('Google OAuth callback failed.')
    return res.redirect(googleCallbackRedirect({ kind: 'failed' }, corsOrigins))
  }
})

function pendingGoogleRegistration(req) {
  const state = readGoogleRegistrationState(
    readCookie(req, GOOGLE_REGISTRATION_COOKIE),
    { secret: process.env.EMAIL_OTP_SECRET }
  )
  return state
}

async function getPendingGoogleRegistration(req) {
  const state = pendingGoogleRegistration(req)
  if (!state) return null
  const registration = await mariaDbAuth.getPendingGoogleRegistration(state.userId)
  return registration.kind === 'pending' ? registration : null
}

app.get('/api/auth/google/registration', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb') return unavailableGoogleAuth(res)
  try {
    const registration = await getPendingGoogleRegistration(req)
    if (!registration) {
      clearCookie(res, GOOGLE_REGISTRATION_COOKIE)
      return res.status(401).json({ error: 'Your Google registration has expired. Start again with Google.' })
    }
    return res.json(registration)
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/google/onboarding', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb') return unavailableGoogleAuth(res)
  try {
    const registration = await getPendingGoogleRegistration(req)
    if (!registration) {
      return res.status(401).json({ error: 'Your Google registration has expired. Start again with Google.' })
    }
    if (registration.step === 'verification') {
      return res.json({
        requiresEmailVerification: true,
        email: registration.email,
        step: 'verification',
      })
    }
    const businessName = String(req.body?.businessName ?? '').trim()
    const phone = String(req.body?.phone ?? '').replace(/[\s-]/g, '')
    if (businessName.length < 2 || businessName.length > 191
      || businessName === GOOGLE_ONBOARDING_BUSINESS_NAME) {
      return res.status(400).json({ error: 'Enter a valid business name.' })
    }
    if (!/^(\+?254|0)[17]\d{8}$/.test(phone)) {
      return res.status(400).json({ error: 'Enter a valid Kenyan phone number (e.g. 0712 345 678).' })
    }

    const code = createEmailOtp()
    const result = await mariaDbAuth.completeGoogleOnboarding({
      userId: pendingGoogleRegistration(req).userId,
      businessName,
      phone,
      emailOtpHash: emailOtpHash(registration.email, code),
    })
    if (result.kind === 'invalid_business_name') {
      return res.status(400).json({ error: 'Enter a valid business name.' })
    }
    if (result.kind === 'invalid_phone') {
      return res.status(400).json({ error: 'Enter a valid Kenyan phone number (e.g. 0712 345 678).' })
    }
    if (result.kind === 'missing_plan') {
      return res.status(503).json({ error: 'Business registration is temporarily unavailable. Please try again.' })
    }
    if (result.kind === 'rate_limited') {
      return res.status(429).json({
        code: 'EMAIL_OTP_RATE_LIMITED',
        error: 'Please wait before requesting another verification code.',
        retryAfterSeconds: result.retryAfterSeconds ?? EMAIL_OTP_RESEND_SECONDS,
      })
    }
    if (result.kind === 'already_onboarded') {
      return res.json({
        requiresEmailVerification: true,
        email: result.email,
        step: 'verification',
      })
    }
    if (result.kind !== 'pending_verification') {
      return res.status(403).json({ error: 'Google business onboarding could not be completed.' })
    }
    const delivery = await sendRegistrationOtp({
      email: result.email,
      code,
      emailDelivery,
    })
    return res.status(delivery.status).json({
      ...delivery.body,
      step: 'verification',
    })
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/google/verify-email', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb') return unavailableGoogleAuth(res)
  const code = String(req.body?.code ?? '').trim()
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter your six-digit verification code.' })
  }
  try {
    const registration = await getPendingGoogleRegistration(req)
    if (!registration) {
      return res.status(401).json({ error: 'Your Google registration has expired. Start again with Google.' })
    }
    if (registration.step !== 'verification') {
      return res.status(409).json({ code: 'GOOGLE_ONBOARDING_REQUIRED', error: 'Complete your business details first.' })
    }
    const result = await mariaDbAuth.verifyEmail({
      email: registration.email,
      codeHash: emailOtpHash(registration.email, code),
    })
    if (result.kind === 'invalid_code' || result.kind === 'expired_code') {
      return res.status(400).json({ error: 'The verification code is incorrect or expired.' })
    }
    if (result.kind === 'too_many_attempts') {
      return res.status(429).json({ error: 'Too many verification attempts. Request a new code.' })
    }
    if (result.kind !== 'authenticated') {
      return res.status(403).json({ error: 'Complete business onboarding before verifying your email.' })
    }
    clearCookie(res, GOOGLE_REGISTRATION_COOKIE)
    res.cookie(SESSION_COOKIE, result.token, googleCookieOptions(30 * 24 * 60 * 60 * 1000))
    return res.json({ token: result.token, business: normBusiness(result.business) })
  } catch (error) {
    return next(error)
  }
})

app.post('/api/auth/google/resend-email-otp', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb') return unavailableGoogleAuth(res)
  try {
    const registration = await getPendingGoogleRegistration(req)
    if (!registration) {
      return res.status(401).json({ error: 'Your Google registration has expired. Start again with Google.' })
    }
    if (registration.step !== 'verification') {
      return res.status(409).json({ code: 'GOOGLE_ONBOARDING_REQUIRED', error: 'Complete your business details first.' })
    }
    const code = createEmailOtp()
    const result = await mariaDbAuth.resendEmailOtp({
      email: registration.email,
      codeHash: emailOtpHash(registration.email, code),
    })
    if (result.kind === 'rate_limited') {
      return res.status(429).json({
        code: 'EMAIL_OTP_RATE_LIMITED',
        error: 'Please wait before requesting another verification code.',
        retryAfterSeconds: result.retryAfterSeconds ?? EMAIL_OTP_RESEND_SECONDS,
      })
    }
    if (result.shouldSend) {
      const delivery = await sendResentOtp({
        email: registration.email,
        code,
        emailDelivery,
      })
      if (delivery.status !== 200) return res.status(delivery.status).json(delivery.body)
    }
    return res.json({ message: 'A new verification code has been sent.' })
  } catch (error) {
    return next(error)
  }
})

app.get('/api/auth/google/session', async (req, res, next) => {
  if (DB_PROVIDER !== 'mariadb') return unavailableGoogleAuth(res)
  const token = readCookie(req, SESSION_COOKIE)
  if (!token) return res.status(401).json({ error: 'Google sign-in could not be completed.' })
  try {
    const session = await mariaDbAuth.findSession(token)
    if (!session) {
      clearCookie(res, SESSION_COOKIE)
      return res.status(401).json({ error: 'Google sign-in could not be completed.' })
    }
    if (await mariaDbAuth.requiresGoogleOnboarding(session)) {
      clearCookie(res, SESSION_COOKIE)
      return res.status(403).json({
        code: 'GOOGLE_REGISTRATION_INCOMPLETE',
        error: 'Complete business onboarding and email verification before accessing the application.',
      })
    }
    const context = await mariaDbAuth.getBootstrap(session)
    if (!context) {
      clearCookie(res, SESSION_COOKIE)
      return res.status(403).json({ error: 'Google sign-in could not be completed.' })
    }
    return res.json({
      business: normBusiness(context.business),
      onboardingRequired: false,
    })
  } catch (error) {
    return next(error)
  }
})

// ---------- bootstrap (session context) ----------
app.get('/api/bootstrap', async (req, res, next) => {
  if (DB_PROVIDER === 'mariadb') {
    try {
      const context = await mariaDbAuth.getBootstrap(req.session)
      if (!context) {
        return res.status(403).json({ error: 'Your account has no active membership for this business.' })
      }
      const business = normBusiness(context.business)
      const branches = context.branches.map(normBranch)
      const { sub: subscription, restricted, reason: restrictionReason } =
        await mariaDbSubscriptionState(context.subscription)
      const owner = context.member
      const membership = owner
        ? {
          id: owner.id,
          business_id: business.id,
          user_id: owner.user_id,
          email: owner.email,
          full_name: owner.full_name,
          role: owner.role,
          status: owner.status,
        }
        : null
      const profile = owner
        ? { id: owner.user_id, full_name: owner.full_name ?? 'Owner', email: owner.email, phone: owner.phone ?? null, avatar_url: null }
        : null
      const onboardingRequired = await mariaDbAuth.requiresGoogleOnboarding(req.session)
      return res.json({
        business,
        branches,
        subscription,
        plan: context.plan,
        membership,
        profile,
        restricted,
        restrictionReason,
        onboardingRequired,
      })
    } catch (error) {
      return next(error)
    }
  }
  const business = normBusiness(getBusiness())
  if (!business) {
    return res.json({
      business: null,
      branches: [],
      subscription: null,
      plan: null,
      membership: null,
      profile: null,
      restricted: true,
      restrictionReason: 'NO_SUBSCRIPTION',
    })
  }
  const bid = business.id
  const branches = db.prepare('SELECT * FROM branches WHERE business_id = ? AND is_active = 1 ORDER BY is_default DESC, id').all(bid).map(normBranch)
  const { sub: subscription, restricted, reason: restrictionReason } = subscriptionState(bid)
  const plan = subscription ? db.prepare('SELECT * FROM plans WHERE id = ?').get(subscription.plan_id) ?? null : null
  const currentUser = db.prepare('SELECT id, email FROM users WHERE id = ?').get(req.session.user_id)
  const owner = currentUser ? db.prepare("SELECT * FROM business_members WHERE business_id = ? AND email = ? AND status = 'active' LIMIT 1").get(bid, currentUser.email) : null
  const membership = owner ? { id: owner.id, business_id: bid, user_id: currentUser.id, email: owner.email, full_name: owner.full_name, role: owner.role, status: owner.status } : null
  const profile = owner ? { id: currentUser.id, full_name: owner.full_name ?? 'Owner', email: owner.email, phone: owner.phone ?? null, avatar_url: null } : null
  res.json({ business, branches, subscription, plan, membership, profile, restricted, restrictionReason })
})

// ---------- plans ----------
app.get('/api/plans', async (_req, res, next) => {
  if (DB_PROVIDER === 'mariadb') {
    try {
      return res.json(await mariaDbAuth.getPlans())
    } catch (error) {
      return next(error)
    }
  }
  res.json(db.prepare('SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order').all())
})

// ---------- support tickets ----------
const SUPPORT_TICKET_CATEGORIES = new Set(['general', 'billing', 'technical', 'account', 'other'])
const SUPPORT_TICKET_STATUSES = new Set([
  'OPEN', 'IN_PROGRESS', 'WAITING_FOR_CUSTOMER', 'RESOLVED', 'CLOSED',
])

app.post('/api/support/tickets', async (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  const email = String(req.body?.email ?? '').trim().toLowerCase()
  const subject = String(req.body?.subject ?? '').trim().replace(/\s+/g, ' ')
  const message = String(req.body?.message ?? '').trim()
  const category = String(req.body?.category ?? 'general').trim().toLowerCase()
  const idempotencyKey = String(req.get('Idempotency-Key') ?? req.body?.idempotencyKey ?? '').trim()
  const errors = []
  if (!name || name.length > 120) errors.push('Enter your name (up to 120 characters).')
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.push('Enter a valid reply-to email address.')
  }
  if (!subject || subject.length > 120) errors.push('Enter a subject (up to 120 characters).')
  if (message.length < 10 || message.length > 5000) {
    errors.push('Your message must be between 10 and 5000 characters.')
  }
  if (!SUPPORT_TICKET_CATEGORIES.has(category)) errors.push('Choose a valid support category.')
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    errors.push('A valid ticket submission key is required.')
  }
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  const bid = businessId()
  const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(req.session.user_id)
  if (!bid || !user) return res.status(403).json({ error: 'Your authenticated business context is unavailable.' })

  const createTicket = db.transaction(() => {
    const existing = db.prepare(`
      SELECT t.id, t.ticket_ref, t.notification_status, t.status
      FROM support_tickets t
      WHERE t.business_id = ? AND t.created_by_user_id = ? AND t.idempotency_key = ?
    `).get(bid, user.id, idempotencyKey)
    if (existing) return { ...existing, duplicate: true }

    const ticketRef = `HH-${crypto.randomUUID().toUpperCase()}`
    const inserted = db.prepare(`
      INSERT INTO support_tickets
        (ticket_ref, business_id, created_by_user_id, contact_name, contact_email,
         subject, message, category, priority, idempotency_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'NORMAL', ?)
    `).run(ticketRef, bid, user.id, name, email, subject, message, category, idempotencyKey)
    const ticketId = Number(inserted.lastInsertRowid)
    db.prepare(`
      INSERT INTO support_ticket_events
        (ticket_id, business_id, actor_user_id, actor_role, event_type, new_status, notification_status)
      VALUES (?, ?, ?, ?, 'created', 'OPEN', 'pending')
    `).run(ticketId, bid, user.id, req.role)
    return { id: ticketId, ticket_ref: ticketRef, status: 'OPEN', duplicate: false }
  })
  const ticket = createTicket.immediate()
  if (ticket.duplicate) {
    return res.status(200).json({
      ticketRef: ticket.ticket_ref,
      status: ticket.status,
      notificationStatus: ticket.notification_status,
      duplicate: true,
    })
  }

  const business = getBusiness()
  const notificationStatus = await emailDelivery.send({
    to: process.env.SUPPORT_EMAIL,
    replyTo: email,
    subject: `[HELATRAK Support ${ticket.ticket_ref}] ${subject}`,
    text: [
      `Ticket: ${ticket.ticket_ref}`,
      `Business: ${business?.name ?? 'Unknown'}`,
      `Name: ${name}`,
      `Reply-to: ${email}`,
      `Category: ${category}`,
      '',
      message,
    ].join('\n'),
  })
  const updateNotification = db.transaction(() => {
    db.prepare('UPDATE support_tickets SET notification_status = ? WHERE id = ? AND business_id = ?')
      .run(notificationStatus, ticket.id, bid)
    db.prepare(`
      UPDATE support_ticket_events
      SET notification_status = ?
      WHERE ticket_id = ? AND business_id = ? AND event_type = 'created'
    `).run(notificationStatus, ticket.id, bid)
  })
  updateNotification.immediate()
  return res.status(201).json({
    ticketRef: ticket.ticket_ref,
    status: ticket.status,
    notificationStatus,
  })
})

app.get('/api/support/tickets', (req, res) => {
  const bid = businessId()
  const tickets = db.prepare(`
    SELECT ticket_ref AS ticketRef, subject, category, priority, status,
           created_at AS createdAt, updated_at AS updatedAt, resolved_at AS resolvedAt
    FROM support_tickets
    WHERE business_id = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  `).all(bid)
  res.json(tickets)
})

app.get('/api/support/tickets/:ticketRef', (req, res) => {
  const bid = businessId()
  const ticket = db.prepare(`
    SELECT id, ticket_ref AS ticketRef, contact_name AS contactName,
           contact_email AS contactEmail, subject, message, category, priority,
           status, created_at AS createdAt, updated_at AS updatedAt,
           resolved_at AS resolvedAt
    FROM support_tickets
    WHERE business_id = ? AND ticket_ref = ?
  `).get(bid, req.params.ticketRef)
  if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' })

  const events = db.prepare(`
    SELECT e.actor_role AS actorRole, e.event_type AS eventType,
           e.previous_status AS previousStatus, e.new_status AS newStatus,
           e.message, e.notification_status AS notificationStatus,
           e.created_at AS createdAt, u.full_name AS actorName
    FROM support_ticket_events e
    JOIN users u ON u.id = e.actor_user_id
    WHERE e.business_id = ? AND e.ticket_id = ?
    ORDER BY e.created_at, e.id
  `).all(bid, ticket.id)
  const { id: _ticketId, ...ticketDetails } = ticket
  res.json({ ticket: ticketDetails, events })
})

app.put('/api/support/tickets/:ticketRef/status', requireRole(...ADMIN_ROLES), (req, res) => {
  const status = String(req.body?.status ?? '').trim().toUpperCase()
  if (!SUPPORT_TICKET_STATUSES.has(status)) {
    return res.status(400).json({ error: 'Choose a valid support ticket status.' })
  }
  const bid = businessId()
  const updateStatus = db.transaction(() => {
    const ticket = db.prepare(`
      SELECT id, ticket_ref, status
      FROM support_tickets
      WHERE business_id = ? AND ticket_ref = ?
    `).get(bid, req.params.ticketRef)
    if (!ticket) return null
    if (ticket.status === status) return { ...ticket, changed: false }

    db.prepare(`
      UPDATE support_tickets
      SET status = ?, updated_at = datetime('now'),
          resolved_at = CASE
            WHEN ? IN ('RESOLVED', 'CLOSED') THEN COALESCE(resolved_at, datetime('now'))
            ELSE NULL
          END
      WHERE id = ? AND business_id = ?
    `).run(status, status, ticket.id, bid)
    db.prepare(`
      INSERT INTO support_ticket_events
        (ticket_id, business_id, actor_user_id, actor_role, event_type, previous_status, new_status)
      VALUES (?, ?, ?, ?, 'status_changed', ?, ?)
    `).run(ticket.id, bid, req.session.user_id, req.role, ticket.status, status)
    return { ...ticket, status, changed: true }
  })
  const ticket = updateStatus.immediate()
  if (!ticket) return res.status(404).json({ error: 'Support ticket not found.' })
  res.json({ ticketRef: ticket.ticket_ref, status: ticket.status, changed: ticket.changed })
})

app.post('/api/support/tickets/:ticketRef/responses', requireRole(...ADMIN_ROLES), async (req, res) => {
  const message = String(req.body?.message ?? '').trim()
  const idempotencyKey = String(req.get('Idempotency-Key') ?? req.body?.idempotencyKey ?? '').trim()
  const errors = []
  if (message.length < 10 || message.length > 5000) {
    errors.push('The response must be between 10 and 5000 characters.')
  }
  if (!/^[a-zA-Z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    errors.push('A valid response submission key is required.')
  }
  if (errors.length) return res.status(400).json({ error: errors.join(' ') })

  const bid = businessId()
  const addResponse = db.transaction(() => {
    const ticket = db.prepare(`
      SELECT id, ticket_ref, contact_email
      FROM support_tickets
      WHERE business_id = ? AND ticket_ref = ?
    `).get(bid, req.params.ticketRef)
    if (!ticket) return null
    const existing = db.prepare(`
      SELECT id, notification_status
      FROM support_ticket_events
      WHERE ticket_id = ? AND actor_user_id = ? AND idempotency_key = ?
    `).get(ticket.id, req.session.user_id, idempotencyKey)
    if (existing) return { ...ticket, eventId: existing.id, notificationStatus: existing.notification_status, duplicate: true }

    const inserted = db.prepare(`
      INSERT INTO support_ticket_events
        (ticket_id, business_id, actor_user_id, actor_role, event_type, message,
         idempotency_key, notification_status)
      VALUES (?, ?, ?, ?, 'response_added', ?, ?, 'pending')
    `).run(ticket.id, bid, req.session.user_id, req.role, message, idempotencyKey)
    db.prepare('UPDATE support_tickets SET updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
      .run(ticket.id, bid)
    return { ...ticket, eventId: Number(inserted.lastInsertRowid), duplicate: false }
  })
  const response = addResponse.immediate()
  if (!response) return res.status(404).json({ error: 'Support ticket not found.' })
  if (response.duplicate) {
    return res.status(200).json({
      ticketRef: response.ticket_ref,
      notificationStatus: response.notificationStatus,
      duplicate: true,
    })
  }

  const notificationStatus = await emailDelivery.send({
    to: response.contact_email,
    replyTo: process.env.SUPPORT_EMAIL,
    subject: `[HELATRAK Support ${response.ticket_ref}] A response to your ticket`,
    text: `A business administrator has responded to ticket ${response.ticket_ref}:\n\n${message}`,
  })
  db.transaction(() => {
    db.prepare('UPDATE support_ticket_events SET notification_status = ? WHERE id = ? AND business_id = ?')
      .run(notificationStatus, response.eventId, bid)
  }).immediate()
  res.status(201).json({
    ticketRef: response.ticket_ref,
    notificationStatus,
  })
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
  const rawBranchId = req.query.branchId
  if (rawBranchId == null || rawBranchId === '') {
    return res.json(db.prepare('SELECT * FROM products WHERE business_id = ? ORDER BY created_at DESC').all(bid).map(normProduct))
  }
  const branchId = Number(rawBranchId)
  if (!Number.isSafeInteger(branchId) || !db.prepare('SELECT id FROM branches WHERE id = ? AND business_id = ?').get(branchId, bid)) {
    return res.status(400).json({error:'Branch not found'})
  }
  const rows = db.prepare(`SELECT p.*, COALESCE(bs.quantity, 0) AS selected_stock FROM products p
    LEFT JOIN branch_stock bs ON bs.product_id = p.id AND bs.branch_id = ?
    WHERE p.business_id = ? ORDER BY p.created_at DESC`).all(branchId,bid)
  res.json(rows.map(({selected_stock,...product})=>normProduct({...product,stock_quantity:selected_stock})))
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
  if (movementType === 'purchase_reversal') {
    return res.status(400).json({ error: 'Purchase reversals must be created by cancelling the purchase.' })
  }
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
  const raw = req.query.customerId
  if (raw == null) return res.json(db.prepare('SELECT * FROM sales WHERE business_id = ? ORDER BY sale_date DESC LIMIT 200').all(bid))
  const id = Number(raw)
  if (!Number.isSafeInteger(id) || id < 1 || !db.prepare('SELECT id FROM customers WHERE business_id = ? AND id = ?').get(bid,id)) return res.status(400).json({error:'Customer not found'})
  res.json(db.prepare('SELECT * FROM sales WHERE business_id = ? AND customer_id = ? ORDER BY sale_date DESC LIMIT 200').all(bid,id))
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

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body
    : {}
  const {
    branchId,
    customerId,
    items,
    payments: submittedPayments,
    discountTotal,
    idempotencyKey,
  } = body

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
    const amount = payment.amount
    const reference = payment.reference == null
      ? null
      : String(payment.reference).trim()

    if (!['cash', 'mpesa', 'bank', 'card'].includes(method)) {
      return res.status(400).json({ error: 'A valid payment method is required.' })
    }

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'Payment amounts must be positive valid numbers.' })
    }

    if ('status' in payment || 'payment_status' in payment) {
      return res.status(400).json({ error: 'Payment status is determined by the server.' })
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
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Invalid sale item')
        }
        const p = db.prepare(
          'SELECT * FROM products WHERE id = ? AND business_id = ?'
        ).get(item.product_id, bid)

        if (!p) throw new Error('Product not found')

        const qty = item.quantity

        if (typeof qty !== 'number' || !Number.isFinite(qty) || qty <= 0) {
          throw new Error('Invalid quantity')
        }

        const unitPrice = Number(p.selling_price)
        const taxRate = Number(p.tax_rate)
        if (!Number.isFinite(unitPrice) || unitPrice < 0 ||
          !Number.isFinite(taxRate) || taxRate < 0) {
          throw new Error(`Invalid pricing for ${p.name}`)
        }

        if (Number(p.stock_quantity) < qty) {
          const biz = db.prepare(
            'SELECT allow_negative_stock FROM businesses WHERE id = ?'
          ).get(bid)

          if (!bool(biz.allow_negative_stock)) {
            throw new Error(`Insufficient stock for ${p.name}`)
          }
        }

        const line = qty * unitPrice
        const tax = line * (taxRate / 100)
        const itemDiscount = item.discount_amount ?? 0

        if (!Number.isFinite(line) || !Number.isFinite(tax) ||
          typeof itemDiscount !== 'number' || !Number.isFinite(itemDiscount) ||
          itemDiscount < 0 || itemDiscount > line) {
          throw new Error('Invalid sale item amount or discount')
        }
        subtotal += line
        taxTotal += tax

        lines.push({
          p,
          qty,
          line,
          tax,
          itemDiscount,
          orderDiscount: 0,
        })
      }

      const requestedDiscount = discountTotal ?? 0

      if (typeof requestedDiscount !== 'number' || !Number.isFinite(requestedDiscount) ||
        requestedDiscount < 0) {
        throw new Error('Invalid sale discount')
      }

      const itemDiscountTotal = lines.reduce((sum, line) => sum + line.itemDiscount, 0)
      const discount = itemDiscountTotal + Math.min(requestedDiscount, subtotal - itemDiscountTotal)
      if (!Number.isFinite(subtotal) || !Number.isFinite(taxTotal) ||
        !Number.isFinite(itemDiscountTotal) || !Number.isFinite(discount)) {
        throw new Error('Invalid sale totals')
      }
      let orderDiscountRemaining = discount - itemDiscountTotal
      const remainingSubtotal = subtotal - itemDiscountTotal
      let allocatedOrderDiscount = 0
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index]
        const remainingLine = line.line - line.itemDiscount
        const allocation = index === lines.length - 1
          ? orderDiscountRemaining - allocatedOrderDiscount
          : remainingSubtotal > 0 ? orderDiscountRemaining * (remainingLine / remainingSubtotal) : 0
        line.orderDiscount = allocation
        allocatedOrderDiscount += allocation
      }
      const lineTotals = lines.map((line) => line.line - line.itemDiscount - line.orderDiscount)
      const total = lines.reduce((sum, line, index) => sum + lineTotals[index] + line.tax, 0)
      if (!Number.isFinite(total)) throw new Error('Invalid sale total')

      const paid = validatedPayments.reduce(
        (sum, payment) => sum + payment.amount,
        0
      )

      if (!Number.isFinite(paid)) {
        throw new Error('Invalid total payment amount')
      }

      const paymentTolerance = Number.EPSILON * Math.max(1, Math.abs(total), Math.abs(paid)) * 4
      if (paid > total + paymentTolerance) {
        throw new Error('Payment exceeds the sale total')
      }

      const rawOutstanding = Math.max(0, total - paid)
      const outstanding = rawOutstanding <= paymentTolerance ? 0 : rawOutstanding
      const status = outstanding === 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid'
      const requestedPaymentStatus = body.payment_status ?? body.paymentStatus
      if (requestedPaymentStatus !== undefined &&
        (!['paid', 'partial', 'unpaid'].includes(requestedPaymentStatus) ||
          requestedPaymentStatus !== status)) {
        throw new Error('Payment status does not match the amount paid')
      }
      if (outstanding > 0 && !customerId) {
        throw new Error('A customer is required for credit sales')
      }

      let customer = null
      if (customerId) {
        customer = db.prepare(
          'SELECT * FROM customers WHERE id = ? AND business_id = ?'
        ).get(customerId, bid)
        if (!customer) throw new Error('Customer not found')
      }

      if (outstanding > 0) {
        const creditLimit = Number(customer.credit_limit ?? 0)
        const currentBalance = Number(customer.outstanding_balance ?? 0)
        if (!Number.isFinite(creditLimit) || creditLimit < 0 ||
          !Number.isFinite(currentBalance) || currentBalance < 0) {
          throw new Error('Customer credit settings are invalid')
        }
        const proposedExposure = currentBalance + outstanding
        const creditTolerance = Number.EPSILON *
          Math.max(1, Math.abs(proposedExposure), Math.abs(creditLimit)) * 4
        if (proposedExposure > creditLimit + creditTolerance) {
          throw new Error('Credit limit exceeded')
        }
      }

      const count = db.prepare(
        'SELECT COUNT(*) AS c FROM sales WHERE business_id = ?'
      ).get(bid).c

      const receipt = `RCP-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(count + 1).padStart(5, '0')}`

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
        outstanding,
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
          l.itemDiscount + l.orderDiscount,
          l.tax,
          l.line - l.itemDiscount - l.orderDiscount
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

      if (customer) {
        db.prepare(
          `UPDATE customers
           SET outstanding_balance = outstanding_balance + ?,
               total_purchases = total_purchases + ?,
               last_purchase_at = datetime('now'),
               updated_at = datetime('now')
           WHERE id = ? AND business_id = ?`
        ).run(
          outstanding,
          total,
          customerId,
          bid
        )
      }

      audit(bid, 'sale.create', 'sale', saleId, { receipt, total })

      return saleId
    })

    const saleId = tx.immediate()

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
  const customer = db.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').get(req.params.id, bid)
  if (!customer) return res.status(404).json({ error: 'Customer not found' })
  const hasFinancialHistory = Number(customer.outstanding_balance) > 0
    || db.prepare('SELECT 1 FROM sales WHERE business_id = ? AND customer_id = ? LIMIT 1').get(bid, customer.id)
    || db.prepare('SELECT 1 FROM customer_payments WHERE business_id = ? AND customer_id = ? LIMIT 1').get(bid, customer.id)
  if (hasFinancialHistory) {
    return res.status(409).json({ error: 'Customers with balances or financial history cannot be deleted.' })
  }
  db.prepare('DELETE FROM customers WHERE id = ? AND business_id = ?').run(customer.id, bid)
  res.json({ ok: true })
})
app.post('/api/customers/:id/repay', requireRole(...SELL_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body
    : {}
  const customerId = Number(req.params.id)
  const amount = body.amount
  const method = body.method ?? 'cash'
  const reference = body.reference == null
    ? null
    : typeof body.reference === 'string'
      ? body.reference.trim()
      : ''
  const idempotencyKey = typeof body.idempotencyKey === 'string'
    ? body.idempotencyKey.trim()
    : ''
  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return res.status(400).json({ error: 'Invalid customer ID.' })
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'Repayment amount must be a positive valid number.' })
  }
  if (!['cash', 'mpesa', 'bank', 'card'].includes(method)) {
    return res.status(400).json({ error: 'A valid repayment method is required.' })
  }
  if (reference === '' && body.reference != null) {
    return res.status(400).json({ error: 'Repayment reference must be text.' })
  }
  if (reference !== null && reference.length > 200) {
    return res.status(400).json({ error: 'Repayment reference is too long.' })
  }
  if (!idempotencyKey || idempotencyKey.length > 200) {
    return res.status(400).json({ error: 'A valid repayment idempotency key is required.' })
  }

  try {
    const tx = db.transaction(() => {
      const previous = db.prepare(
        'SELECT * FROM customer_payments WHERE business_id = ? AND idempotency_key = ?'
      ).get(bid, idempotencyKey)
      if (previous) {
        const amountTolerance = Number.EPSILON *
          Math.max(1, Math.abs(Number(previous.amount)), Math.abs(amount)) * 8
        if (previous.customer_id !== customerId ||
          Math.abs(Number(previous.amount) - amount) > amountTolerance ||
          previous.method !== method || previous.reference !== reference) {
          return { conflict: true }
        }
        const allocations = db.prepare(`
          SELECT sale_id AS saleId, opening_balance_id AS openingBalanceId, amount
          FROM customer_payment_allocations
          WHERE business_id = ? AND customer_payment_id = ?
          ORDER BY id
        `).all(bid, previous.id)
        return { paymentId: previous.id, allocations, deduplicated: true }
      }

      const c = db.prepare('SELECT * FROM customers WHERE id = ? AND business_id = ?').get(customerId, bid)
      if (!c) return { notFound: true }
      const customerBalance = Number(c.outstanding_balance)
      if (!Number.isFinite(customerBalance) || customerBalance < 0) {
        throw new Error('Customer outstanding balance is invalid')
      }

      const sales = db.prepare(`
        SELECT id, total, amount_paid, outstanding_balance, payment_status
        FROM sales
        WHERE business_id = ? AND customer_id = ? AND status != 'voided'
        ORDER BY sale_date ASC, id ASC
      `).all(bid, customerId).map((sale) => ({
        ...sale,
        total: Number(sale.total),
        amountPaid: Number(sale.amount_paid),
        outstanding: Number(sale.outstanding_balance),
      }))
      const openingBalance = db.prepare(`
        SELECT id, remaining_balance
        FROM customer_opening_balances
        WHERE business_id = ? AND customer_id = ?
      `).get(bid, customerId) ?? null
      const openingOutstanding = Number(openingBalance?.remaining_balance ?? 0)
      if (!Number.isFinite(openingOutstanding) || openingOutstanding < 0 ||
        sales.some((sale) => !Number.isFinite(sale.total) ||
          !Number.isFinite(sale.outstanding) || sale.outstanding < 0 || sale.outstanding > sale.total)) {
        throw new Error('Customer credit ledger is invalid')
      }

      const ledgerBalance = sales.reduce((sum, sale) => sum + sale.outstanding, 0) + openingOutstanding
      const tolerance = Number.EPSILON *
        Math.max(1, Math.abs(customerBalance), Math.abs(ledgerBalance), Math.abs(amount)) * 8
      if (sales.some((sale) => !Number.isFinite(sale.total) ||
        !Number.isFinite(sale.amountPaid) || !Number.isFinite(sale.outstanding) ||
        sale.total < 0 || sale.amountPaid < 0 || sale.outstanding < 0 ||
        sale.outstanding > sale.total ||
        Math.abs(sale.total - sale.amountPaid - sale.outstanding) > tolerance ||
        sale.payment_status !== (sale.outstanding === 0
          ? 'paid'
          : sale.amountPaid > 0
            ? 'partial'
            : 'unpaid'))) {
        throw new Error('Customer sale balances are invalid')
      }
      if (Math.abs(customerBalance - ledgerBalance) > tolerance) {
        throw new Error('Customer balance does not match the credit ledger; manual reconciliation is required.')
      }
      if (amount > customerBalance + tolerance) {
        throw new Error('Payment exceeds outstanding balance')
      }

      const acceptedAmount = Math.min(amount, customerBalance)
      const payment = db.prepare(`
        INSERT INTO customer_payments
          (business_id, customer_id, amount, method, reference, idempotency_key)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(bid, customerId, acceptedAmount, method, reference, idempotencyKey)
      const paymentId = Number(payment.lastInsertRowid)
      let remaining = acceptedAmount
      const allocations = []

      for (const sale of sales) {
        if (remaining <= 0) break
        const allocation = Math.min(remaining, sale.outstanding)
        if (allocation <= 0) continue
        const rawOutstanding = sale.outstanding - allocation
        const outstanding = rawOutstanding <= tolerance ? 0 : rawOutstanding
        const amountPaid = sale.total - outstanding
        const status = outstanding === 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'unpaid'
        db.prepare(`
          UPDATE sales
          SET amount_paid = ?, outstanding_balance = ?, payment_status = ?
          WHERE id = ? AND business_id = ? AND customer_id = ?
        `).run(amountPaid, outstanding, status, sale.id, bid, customerId)
        db.prepare(`
          INSERT INTO customer_payment_allocations
            (business_id, customer_id, customer_payment_id, sale_id, amount)
          VALUES (?, ?, ?, ?, ?)
        `).run(bid, customerId, paymentId, sale.id, allocation)
        allocations.push({ saleId: sale.id, openingBalanceId: null, amount: allocation })
        remaining -= allocation
      }

      if (remaining > 0) {
        if (!openingBalance || remaining > openingOutstanding + tolerance) {
          throw new Error('Repayment could not be fully allocated to outstanding balances')
        }
        const allocation = Math.min(remaining, openingOutstanding)
        const rawOpeningRemaining = openingOutstanding - allocation
        const openingRemainingAfter = rawOpeningRemaining <= tolerance ? 0 : rawOpeningRemaining
        db.prepare(`
          UPDATE customer_opening_balances
          SET remaining_balance = ?, updated_at = datetime('now')
          WHERE id = ? AND business_id = ? AND customer_id = ?
        `).run(openingRemainingAfter, openingBalance.id, bid, customerId)
        db.prepare(`
          INSERT INTO customer_payment_allocations
            (business_id, customer_id, customer_payment_id, opening_balance_id, amount)
          VALUES (?, ?, ?, ?, ?)
        `).run(bid, customerId, paymentId, openingBalance.id, allocation)
        allocations.push({ saleId: null, openingBalanceId: openingBalance.id, amount: allocation })
        remaining -= allocation
      }
      if (remaining > tolerance) {
        throw new Error('Repayment could not be fully allocated')
      }
      const allocatedAmount = allocations.reduce((sum, allocation) => sum + allocation.amount, 0)
      if (Math.abs(allocatedAmount - acceptedAmount) > tolerance) {
        throw new Error('Repayment allocations do not match the recorded payment')
      }

      const remainingSales = db.prepare(`
        SELECT COALESCE(SUM(outstanding_balance), 0) AS balance
        FROM sales
        WHERE business_id = ? AND customer_id = ? AND status != 'voided'
      `).get(bid, customerId).balance
      const remainingOpening = openingBalance
        ? db.prepare('SELECT remaining_balance FROM customer_opening_balances WHERE id = ? AND business_id = ?').get(openingBalance.id, bid).remaining_balance
        : 0
      const reconciledBalance = Number(remainingSales) + Number(remainingOpening)
      if (Math.abs(customerBalance - acceptedAmount - reconciledBalance) > tolerance) {
        throw new Error('Repayment allocation did not reconcile the customer balance')
      }
      db.prepare(`
        UPDATE customers SET outstanding_balance = ?, updated_at = datetime('now')
        WHERE id = ? AND business_id = ?
      `).run(reconciledBalance, customerId, bid)
      audit(bid, 'customer.repay', 'customer_payments', paymentId, {
        amount: acceptedAmount,
        allocations,
        reference,
      })
      return { paymentId, allocations, deduplicated: false }
    })
    const result = tx.immediate()
    if (result.notFound) return res.status(404).json({ error: 'Customer not found.' })
    if (result.conflict) {
      return res.status(409).json({ error: 'Repayment idempotency key was already used for a different request.' })
    }
    res.json({ ok: true, ...result })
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
  const reversals = db.prepare(`
    SELECT id, product_id, branch_id, quantity, reversal_of_movement_id, notes, created_at
    FROM inventory_movements
    WHERE business_id = ? AND reference_type = 'purchase_reversal' AND reference_id = ?
    ORDER BY id
  `).all(bid, purchase.id)
  res.json({ purchase, items, reversals })
})
app.post('/api/purchases', requireRole(...PURCHASE_ROLES), requireActiveSubscription, (req, res) => {
  const bid = requireBusiness(res); if (!bid) return
  const b = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}
  const purchaseReference = typeof b.purchase_reference === 'string' ? b.purchase_reference.trim() : ''
  if (!purchaseReference) return res.status(400).json({ error: 'Purchase reference is required' })
  if (!Array.isArray(b.items) || b.items.length === 0) return res.status(400).json({ error: 'Add at least one item' })
  if (b.payment_status !== undefined && b.payment_status !== 'unpaid') {
    return res.status(400).json({ error: 'Purchase payments are not supported; new purchases must remain unpaid.' })
  }
  if (b.amount_paid !== undefined && (!Number.isFinite(Number(b.amount_paid)) || Number(b.amount_paid) !== 0)) {
    return res.status(400).json({ error: 'Purchase payments are not supported.' })
  }
  try {
    const tx = db.transaction(() => {
      assertBranchBelongsToBusiness(b.branch_id, bid)
      assertOptionalEntityBelongsToBusiness('suppliers', b.supplier_id, bid, 'Supplier')
      const costsByProduct = new Map()
      const validatedItems = b.items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid purchase item')
        const productId = Number(item.product_id)
        const quantity = Number(item.quantity)
        const costPrice = Number(item.cost_price)
        if (!Number.isSafeInteger(productId) || productId <= 0 ||
          !Number.isFinite(quantity) || quantity <= 0 ||
          !Number.isFinite(costPrice) || costPrice < 0) {
          throw new Error('Purchase items require a valid product, positive quantity and non-negative cost.')
        }
        const product = db.prepare(
          'SELECT id, cost_price FROM products WHERE id = ? AND business_id = ?'
        ).get(productId, bid)
        if (!product) throw new Error('Product not found')
        const previousCostPrice = costsByProduct.has(productId)
          ? costsByProduct.get(productId)
          : Number(product.cost_price)
        if (!Number.isFinite(previousCostPrice) || previousCostPrice < 0) {
          throw new Error(`Product ${productId} has an invalid cost price`)
        }
        costsByProduct.set(productId, costPrice)
        return {
          productId,
          quantity,
          costPrice,
          previousCostPrice,
          lineTotal: quantity * costPrice,
        }
      })
      const total = validatedItems.reduce((sum, item) => sum + item.lineTotal, 0)
      if (!Number.isFinite(total)) throw new Error('Purchase total is invalid')
      const purchase = db.prepare(
        `INSERT INTO purchases (business_id, branch_id, supplier_id, purchase_reference, invoice_reference, status, payment_status, total_amount, received_date)
         VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?)`
      ).run(bid, b.branch_id ?? null, b.supplier_id ?? null, purchaseReference, b.invoice_reference || null, 'unpaid', total, b.received_date || null)
      const purchaseId = Number(purchase.lastInsertRowid)
      for (const item of validatedItems) {
        db.prepare(`
          INSERT INTO purchase_items
            (purchase_id, product_id, quantity, cost_price, previous_cost_price, line_total)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          purchaseId,
          item.productId,
          item.quantity,
          item.costPrice,
          item.previousCostPrice,
          item.lineTotal
        )
        recordStockMovement(
          bid,
          b.branch_id ?? null,
          item.productId,
          'received',
          item.quantity,
          'purchase',
          purchaseId,
          `Purchase ${purchaseReference}`
        )
        // The latest purchase cost becomes the product cost price.
        db.prepare('UPDATE products SET cost_price = ?, updated_at = datetime(\'now\') WHERE id = ? AND business_id = ?')
          .run(item.costPrice, item.productId, bid)
      }
      audit(bid, 'purchase.create', 'purchase', purchaseId, { reference: purchaseReference, total })
      return purchaseId
    })
    res.status(201).json({ purchaseId: tx.immediate() })
  } catch (e) { res.status(400).json({ error: e.message }) }
})

function cancelPurchase(req, res) {
  const bid = requireBusiness(res); if (!bid) return
  const purchaseId = Number(req.params.id)
  if (!Number.isSafeInteger(purchaseId) || purchaseId <= 0) {
    return res.status(400).json({ error: 'Invalid purchase ID.' })
  }
  const suppliedReason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : ''
  if (req.method === 'POST' && (!suppliedReason || suppliedReason.length > 500)) {
    return res.status(400).json({ error: 'A cancellation reason of 1–500 characters is required.' })
  }
  const reason = suppliedReason || 'Cancelled through the purchase deletion endpoint.'

  try {
    const tx = db.transaction(() => {
      const purchase = db.prepare(
        'SELECT * FROM purchases WHERE id = ? AND business_id = ?'
      ).get(purchaseId, bid)
      if (!purchase) return { notFound: true }
      if (purchase.status === 'cancelled') return { alreadyCancelled: true }
      if (purchase.status !== 'received') return { invalidStatus: true }

      const paidAmount = Number(purchase.amount_paid)
      if (purchase.payment_status !== 'unpaid' || !Number.isFinite(paidAmount) || paidAmount !== 0) {
        return { hasPayments: true }
      }

      const items = db.prepare(`
        SELECT id, product_id, quantity, cost_price, previous_cost_price
        FROM purchase_items
        WHERE purchase_id = ?
        ORDER BY id
      `).all(purchaseId)
      const movements = db.prepare(`
        SELECT id, branch_id, product_id, movement_type, quantity
        FROM inventory_movements
        WHERE business_id = ? AND reference_type = 'purchase' AND reference_id = ?
        ORDER BY id
      `).all(bid, purchaseId)
      if (items.length === 0 || movements.length === 0 ||
        movements.some((movement) => movement.movement_type !== 'received')) {
        return { ledgerMismatch: true }
      }

      const movementKey = (productId, branchId) => `${productId}:${branchId ?? 'null'}`
      const expectedQuantities = new Map()
      for (const item of items) {
        const quantity = Number(item.quantity)
        if (!Number.isFinite(quantity) || quantity <= 0) return { ledgerMismatch: true }
        const key = movementKey(item.product_id, purchase.branch_id)
        expectedQuantities.set(key, (expectedQuantities.get(key) ?? 0) + quantity)
      }
      const recordedQuantities = new Map()
      for (const movement of movements) {
        const quantity = Number(movement.quantity)
        if (movement.branch_id !== purchase.branch_id ||
          !Number.isFinite(quantity) || quantity <= 0) {
          return { ledgerMismatch: true }
        }
        const key = movementKey(movement.product_id, movement.branch_id)
        recordedQuantities.set(key, (recordedQuantities.get(key) ?? 0) + quantity)
      }
      const maxMovementQuantity = [
        ...expectedQuantities.values(),
        ...recordedQuantities.values(),
      ].reduce((maximum, quantity) => Math.max(maximum, Math.abs(quantity)), 1)
      const quantityTolerance = Number.EPSILON * maxMovementQuantity * 8
      if (expectedQuantities.size !== recordedQuantities.size ||
        [...expectedQuantities].some(([key, quantity]) =>
          !recordedQuantities.has(key) ||
          Math.abs(quantity - recordedQuantities.get(key)) > quantityTolerance)) {
        return { ledgerMismatch: true }
      }

      const quantitiesByProduct = new Map()
      for (const [key, quantity] of expectedQuantities) {
        const productId = Number(key.split(':', 1)[0])
        quantitiesByProduct.set(productId, (quantitiesByProduct.get(productId) ?? 0) + quantity)
      }
      for (const [productId, quantity] of quantitiesByProduct) {
        const product = db.prepare(
          'SELECT id, name, stock_quantity, cost_price FROM products WHERE id = ? AND business_id = ?'
        ).get(productId, bid)
        if (!product || Number(product.stock_quantity) < quantity) {
          return { insufficientStock: product?.name ?? `Product ${productId}` }
        }
        if (purchase.branch_id) {
          const branchStock = db.prepare(
            'SELECT quantity FROM branch_stock WHERE branch_id = ? AND product_id = ?'
          ).get(purchase.branch_id, productId)
          if (!branchStock || Number(branchStock.quantity) < quantity) {
            return { insufficientBranchStock: product.name }
          }
        }
      }

      const costUpdates = new Map()
      for (const productId of quantitiesByProduct.keys()) {
        const currentProduct = db.prepare(
          'SELECT cost_price FROM products WHERE id = ? AND business_id = ?'
        ).get(productId, bid)
        const latestPurchaseCost = db.prepare(`
          SELECT pi.cost_price
          FROM purchase_items pi
          JOIN purchases p ON p.id = pi.purchase_id
          WHERE p.business_id = ? AND pi.product_id = ?
          ORDER BY p.id DESC, pi.id DESC
          LIMIT 1
        `).get(bid, productId)
        const currentCost = Number(currentProduct?.cost_price)
        const latestRecordedCost = Number(latestPurchaseCost?.cost_price)
        const costTolerance = Number.EPSILON *
          Math.max(1, Math.abs(currentCost), Math.abs(latestRecordedCost)) * 8
        if (!latestPurchaseCost || Math.abs(currentCost - latestRecordedCost) > costTolerance) continue

        const activePurchaseCost = db.prepare(`
          SELECT pi.cost_price
          FROM purchase_items pi
          JOIN purchases p ON p.id = pi.purchase_id
          WHERE p.business_id = ? AND pi.product_id = ?
            AND p.status != 'cancelled' AND p.id != ?
          ORDER BY p.id DESC, pi.id DESC
          LIMIT 1
        `).get(bid, productId, purchase.id)
        if (activePurchaseCost) {
          costUpdates.set(productId, Number(activePurchaseCost.cost_price))
          continue
        }

        const hasLegacyCostHistory = db.prepare(`
          SELECT 1
          FROM purchase_items pi
          JOIN purchases p ON p.id = pi.purchase_id
          WHERE p.business_id = ? AND pi.product_id = ?
            AND pi.previous_cost_price IS NULL
          LIMIT 1
        `).get(bid, productId)
        const baselineCost = db.prepare(`
          SELECT pi.previous_cost_price AS cost_price
          FROM purchase_items pi
          JOIN purchases p ON p.id = pi.purchase_id
          WHERE p.business_id = ? AND pi.product_id = ? AND pi.previous_cost_price IS NOT NULL
          ORDER BY p.id ASC, pi.id ASC
          LIMIT 1
        `).get(bid, productId)
        if (hasLegacyCostHistory || !baselineCost ||
          !Number.isFinite(Number(baselineCost.cost_price))) {
          const product = db.prepare(
            'SELECT name FROM products WHERE id = ? AND business_id = ?'
          ).get(productId, bid)
          return { costConflict: product?.name ?? `Product ${productId}` }
        }
        costUpdates.set(productId, Number(baselineCost.cost_price))
      }

      const reversalReference = `PUR-REV-${purchase.id}`
      const reversalItems = []
      for (const movement of movements) {
        const notes = `${reversalReference} reverses ${purchase.purchase_reference}; reason: ${reason}`
        recordStockMovement(
          bid,
          movement.branch_id,
          movement.product_id,
          'purchase_reversal',
          movement.quantity,
          'purchase_reversal',
          purchase.id,
          notes,
          movement.id
        )
        const reversalMovementId = Number(
          db.prepare('SELECT last_insert_rowid() AS id').get().id
        )
        reversalItems.push({
          productId: movement.product_id,
          branchId: movement.branch_id,
          originalMovementId: movement.id,
          reversalMovementId,
          quantity: Number(movement.quantity),
        })
      }

      const cancelled = db.prepare(`
        UPDATE purchases
        SET status = 'cancelled', updated_at = datetime('now')
        WHERE id = ? AND business_id = ? AND status = 'received'
      `).run(purchase.id, bid)
      if (cancelled.changes !== 1) throw new Error('Purchase status changed while cancelling')

      for (const [productId, costPrice] of costUpdates) {
        db.prepare(`
          UPDATE products SET cost_price = ?, updated_at = datetime('now')
          WHERE id = ? AND business_id = ?
        `).run(costPrice, productId, bid)
      }

      const actorUserId = req.session.user_id
      audit(bid, 'purchase.cancel', 'purchase', purchase.id, {
        originalReference: purchase.purchase_reference,
        reversalReference,
        reason,
        actorUserId,
        reversalItems,
      })
      return { purchaseId: purchase.id, reversalReference, reversalItems }
    })
    const result = tx.immediate()
    if (result.notFound) return res.status(404).json({ error: 'Purchase not found.' })
    if (result.alreadyCancelled) return res.status(409).json({ error: 'Purchase is already cancelled.' })
    if (result.invalidStatus) return res.status(409).json({ error: 'Only received purchases can be cancelled.' })
    if (result.hasPayments) {
      return res.status(409).json({ error: 'Paid or partially paid purchases cannot be cancelled; reconcile supplier payments first.' })
    }
    if (result.ledgerMismatch) {
      return res.status(409).json({ error: 'Purchase items do not match their recorded stock receipts; manual reconciliation is required.' })
    }
    if (result.insufficientStock) {
      return res.status(409).json({ error: `Cannot reverse purchase: insufficient current stock for ${result.insufficientStock}.` })
    }
    if (result.insufficientBranchStock) {
      return res.status(409).json({ error: `Cannot reverse purchase: insufficient stock at the purchase branch for ${result.insufficientBranchStock}.` })
    }
    if (result.costConflict) {
      return res.status(409).json({ error: `Cannot safely restore the product cost for ${result.costConflict}; legacy cost history is incomplete.` })
    }
    res.json({ ok: true, ...result })
  } catch (e) { res.status(400).json({ error: e.message }) }
}

app.post('/api/purchases/:id/cancel', requireRole(...PURCHASE_ROLES), requireActiveSubscription, cancelPurchase)
app.delete('/api/purchases/:id', requireRole(...PURCHASE_ROLES), requireActiveSubscription, cancelPurchase)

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
app.get('/api/subscription', async (req, res, next) => {
  if (DB_PROVIDER === 'mariadb') {
    try {
      const { subscription: rawSubscription, plan, payments } =
        await mariaDbAuth.getSubscription(req.session.business_id)
      const { sub: subscription, restricted, reason: restrictionReason } =
        await mariaDbSubscriptionState(rawSubscription)
      return res.json({ subscription, plan, payments, restricted, restrictionReason })
    } catch (error) {
      return next(error)
    }
  }
  const bid = requireBusiness(res); if (!bid) return
  const { sub: subscription, restricted, reason: restrictionReason } = subscriptionState(bid)
  const plan = subscription ? db.prepare('SELECT * FROM plans WHERE id = ?').get(subscription.plan_id) ?? null : null
  const payments = db.prepare(`
    SELECT id, business_id, subscription_id, plan_id, amount_kes, method, status,
      mpesa_checkout_request_id, mpesa_receipt_number, phone_number, idempotency_key,
      created_at, updated_at
    FROM payment_transactions WHERE business_id = ? ORDER BY created_at DESC, id DESC LIMIT 20
  `).all(bid)
  res.json({ subscription, plan, payments, restricted, restrictionReason })
})

app.get('/api/subscription/payments/:paymentId', requireRole(...ADMIN_ROLES), async (req, res, next) => {
  if (DB_PROVIDER === 'mariadb') {
    const paymentId = Number(req.params.paymentId)
    if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
      return res.status(404).json({ error: 'Payment not found.' })
    }
    try {
      const payment = await mariaDbAuth.getPayment(req.session.business_id, paymentId)
      if (!payment) return res.status(404).json({ error: 'Payment not found.' })
      return res.json({
        id: payment.id,
        amount_kes: payment.amount_kes,
        method: payment.method,
        status: payment.status,
        mpesa_receipt_number: payment.mpesa_receipt_number,
        created_at: payment.created_at,
        simulated: payment.mpesa_checkout_request_id
          ? payment.mpesa_merchant_request_id === null
          : null,
      })
    } catch (error) {
      return next(error)
    }
  }
  const bid = requireBusiness(res); if (!bid) return
  const paymentId = Number(req.params.paymentId)
  if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
    return res.status(404).json({ error: 'Payment not found.' })
  }
  const payment = db.prepare(`
    SELECT id, amount_kes, method, status, mpesa_checkout_request_id,
      mpesa_merchant_request_id, mpesa_receipt_number, created_at
    FROM payment_transactions WHERE id = ? AND business_id = ?
  `).get(paymentId, bid)
  if (!payment) return res.status(404).json({ error: 'Payment not found.' })
  res.json({
    id: payment.id,
    amount_kes: payment.amount_kes,
    method: payment.method,
    status: payment.status,
    mpesa_receipt_number: payment.mpesa_receipt_number,
    created_at: payment.created_at,
    simulated: payment.mpesa_checkout_request_id
      ? payment.mpesa_merchant_request_id === null
      : null,
  })
})

// ---------- M-Pesa (Daraja) ----------
// Activation has ONE code path (completePayment) used by the verified callback
// and the development-only simulator. Production activates ONLY via callback.
const DARAJA_REQUEST_TIMEOUT_MS = 15_000

class DarajaRequestError extends Error {
  constructor(message, outcomeUnknown = false) {
    super(message)
    this.name = 'DarajaRequestError'
    this.outcomeUnknown = outcomeUnknown
  }
}

async function fetchDaraja(url, options, outcomeUnknown = false) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), DARAJA_REQUEST_TIMEOUT_MS)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch {
    throw new DarajaRequestError('Daraja request failed or timed out.', outcomeUnknown)
  } finally {
    clearTimeout(timeout)
  }
}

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

    const subscription = db.prepare('SELECT * FROM subscriptions WHERE id = ? AND business_id = ?')
      .get(payment.subscription_id, payment.business_id)
    if (!subscription) return { ok: false, error: 'Subscription not found for payment' }
    const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(payment.plan_id)
    if (!plan) return { ok: false, error: 'Plan not found for payment' }

    const now = new Date()
    const existingPeriodStart = parseSubscriptionTimestamp(subscription.current_period_start)
    const existingPeriodEnd = parseSubscriptionTimestamp(subscription.current_period_end)
    const canExtendCurrentPeriod = subscription.status === 'active' &&
      existingPeriodStart !== null && existingPeriodStart <= now.getTime() &&
      existingPeriodEnd !== null && existingPeriodEnd > now.getTime() &&
      existingPeriodEnd > existingPeriodStart
    const periodStart = canExtendCurrentPeriod
      ? new Date(existingPeriodEnd)
      : now
    const end = new Date(periodStart)
    end.setUTCMonth(end.getUTCMonth() + 1)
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
    ).run(payment.plan_id, periodStart.toISOString(), end.toISOString(), payment.subscription_id, payment.business_id)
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
  const tokenRes = await fetchDaraja(`${config.baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` },
  })
  if (!tokenRes.ok) throw new DarajaRequestError(`Daraja OAuth failed (${tokenRes.status}).`)
  let token
  try {
    token = await tokenRes.json()
  } catch {
    throw new DarajaRequestError('Daraja OAuth returned an invalid response.')
  }
  if (typeof token.access_token !== 'string' || !token.access_token) {
    throw new DarajaRequestError('Daraja authentication failed.')
  }
  return token.access_token
}

async function darajaStkPush({ config, phone, amount, accountReference, description }) {
  const accessToken = await darajaAccessToken(config)
  const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14)
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64')
  const response = await fetchDaraja(`${config.baseUrl}/mpesa/stkpush/v1/processrequest`, {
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
  }, true)
  if (!response.ok) throw new DarajaRequestError(`Daraja STK Push returned ${response.status}.`, true)
  let result
  try {
    result = await response.json()
  } catch {
    throw new DarajaRequestError('Daraja STK Push returned an invalid response.', true)
  }
  if (result?.ResponseCode !== undefined && String(result.ResponseCode) !== '0') {
    throw new DarajaRequestError('Daraja rejected the STK Push request.')
  }
  if (String(result?.ResponseCode) !== '0') {
    throw new DarajaRequestError('Daraja STK Push outcome is unknown.', true)
  }
  return result
}

async function queryDarajaPayment(checkoutRequestId, config) {
  const accessToken = await darajaAccessToken(config)
  const timestamp = new Date().toISOString().replace(/[-T:.Z]/g, '').slice(0, 14)
  const password = Buffer.from(`${config.shortcode}${config.passkey}${timestamp}`).toString('base64')
  const queryRes = await fetchDaraja(`${config.baseUrl}/mpesa/stkpushquery/v1/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({
      BusinessShortCode: config.shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: checkoutRequestId,
    }),
  })
  if (!queryRes.ok) throw new DarajaRequestError(`Daraja STK query failed (${queryRes.status}).`)
  let result
  try {
    result = await queryRes.json()
  } catch {
    throw new DarajaRequestError('Daraja STK query returned an invalid response.')
  }
  const validResultCode = typeof result.ResultCode === 'number' ||
    (typeof result.ResultCode === 'string' && /^-?\d+$/.test(result.ResultCode.trim()))
  const resultCode = Number(result.ResultCode)
  if (String(result.ResponseCode) !== '0' || !validResultCode || !Number.isSafeInteger(resultCode)) return null
  return resultCode
}

app.post('/api/subscription/pay', requireRole(...ADMIN_ROLES), async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({ error: 'Automatic M-Pesa subscription payments are temporarily unavailable.' })
  }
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

  const unresolved = db.prepare(`
    SELECT id, status, mpesa_checkout_request_id, mpesa_merchant_request_id
    FROM payment_transactions
    WHERE business_id = ? AND method = 'mpesa' AND status = 'pending'
      AND mpesa_checkout_request_id IS NULL
    ORDER BY id DESC LIMIT 1
  `).get(bid)
  if (unresolved) {
    return res.json({
      paymentId: unresolved.id,
      checkoutRequestId: null,
      status: unresolved.status,
      simulated: null,
      initiationUnknown: true,
      deduplicated: true,
    })
  }

  let idempotencyKey = `${bid}:${plan.id}:${phone}:${Math.floor(Date.now() / 600000)}`
  const existing = db.prepare('SELECT * FROM payment_transactions WHERE idempotency_key = ?').get(idempotencyKey)
  if (existing && (existing.status === 'pending' || existing.status === 'processing')) {
    return res.json({
      paymentId: existing.id,
      checkoutRequestId: existing.mpesa_checkout_request_id,
      status: existing.status,
      simulated: existing.mpesa_checkout_request_id
        ? existing.mpesa_merchant_request_id === null
        : null,
      deduplicated: true,
    })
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
    let stk
    try {
      stk = await darajaStkPush({
        config: darajaConfig,
        phone: normalizedPhone,
        amount: plan.monthly_price_kes,
        accountReference: 'HELATRAK',
        description: `${plan.name} plan subscription`,
      })
    } catch (error) {
      if (!(error instanceof DarajaRequestError) || error.outcomeUnknown) {
        console.error('Daraja STK Push outcome is uncertain; payment remains pending')
        return res.status(202).json({
          paymentId,
          checkoutRequestId: null,
          status: 'pending',
          simulated: false,
          initiationUnknown: true,
        })
      }
      db.prepare("UPDATE payment_transactions SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND business_id = ? AND status = 'pending'")
        .run(paymentId, bid)
      console.error('Daraja STK Push request failed')
      return res.status(502).json({ error: 'Could not start M-Pesa payment. Please try again.' })
    }
    const checkoutRequestId = typeof stk.CheckoutRequestID === 'string' ? stk.CheckoutRequestID.trim() : ''
    const merchantRequestId = typeof stk.MerchantRequestID === 'string' ? stk.MerchantRequestID.trim() : ''
    if (!checkoutRequestId || !merchantRequestId) {
      console.error('Daraja STK Push response omitted request identifiers; payment remains pending')
      return res.status(202).json({
        paymentId,
        checkoutRequestId: null,
        status: 'pending',
        simulated: false,
        initiationUnknown: true,
      })
    }
    let saved
    try {
      saved = db.prepare(
        "UPDATE payment_transactions SET status = 'processing', mpesa_checkout_request_id = ?, mpesa_merchant_request_id = ?, updated_at = datetime('now') WHERE id = ? AND business_id = ? AND status = 'pending'"
      ).run(checkoutRequestId, merchantRequestId, paymentId, bid)
    } catch {
      console.error('Daraja request identifiers could not be stored; payment remains pending')
      return res.status(202).json({
        paymentId,
        checkoutRequestId: null,
        status: 'pending',
        simulated: false,
        initiationUnknown: true,
      })
    }
    if (saved.changes !== 1) {
      console.error('Daraja request identifiers could not be stored; payment remains pending')
      return res.status(202).json({
        paymentId,
        checkoutRequestId: null,
        status: 'pending',
        simulated: false,
        initiationUnknown: true,
      })
    }
    return res.status(202).json({
      paymentId,
      checkoutRequestId,
      status: 'processing',
      simulated: false,
      initiationUnknown: false,
    })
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
      const details = e instanceof Error ? e.stack ?? e.message : String(e)
      console.error('simulated callback failed:', redactSensitiveQueryParams(details))
    }
  }, delay)
  res.status(202).json({ paymentId, checkoutRequestId: checkoutId, status: 'processing', simulated: true })
})

// Daraja callback: authenticate the configured shared secret and validate all
// success fields before atomically completing a payment.
app.post('/api/subscription/mpesa/callback', async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({ ResultCode: 1, ResultDesc: 'Automatic M-Pesa subscription payments are disabled' })
  }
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
  const supplierSpend = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS t
    FROM purchases
    WHERE business_id = ? AND status != 'cancelled'
      AND created_at >= ? AND created_at <= ?
  `).get(bid, `${from}T00:00:00`, `${to}T23:59:59`).t

  res.json({
    pnl: { revenue, cogs, grossProfit, expenses, netProfit: grossProfit - expenses },
    daily,
    productPerf: [...perfMap.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
    slowMovers, inventoryVal, creditTotal, supplierSpend,
  })
})

// ---------- serve built frontend in production ----------
const frontendDirectory = resolveFrontendDirectory({
  env: process.env,
  serverDirectory: __dirname,
})
app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }))
mountFrontendServing(app, frontendDirectory, { production: process.env.NODE_ENV === 'production' })

app.use((err, _req, res, _next) => {
  const details = err instanceof Error ? err.stack ?? err.message : String(err)
  console.error(redactSensitiveQueryParams(details))
  res.status(500).json({ error: 'Internal server error' })
})

let httpServer = null
let startPromise = null
let shutdownPromise = null
let shutdownHandlersRegistered = false
let resourceCleanupPromise = null

const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])

function closeRuntimeResources() {
  if (resourceCleanupPromise) return resourceCleanupPromise

  resourceCleanupPromise = (async () => {
    try {
      emailDelivery.close()
    } catch {
      console.error('SMTP transport shutdown failed.')
      process.exitCode = 1
    }
    try {
      if (mariaDbDatabase) await mariaDbDatabase.close()
    } catch {
      console.error('MariaDB pool shutdown failed.')
      process.exitCode = 1
    }
  })()

  return resourceCleanupPromise
}

function shutdown(signal) {
  if (shutdownPromise) return shutdownPromise

  shutdownPromise = new Promise((resolve) => {
    if (!httpServer?.listening) {
      closeRuntimeResources().then(resolve)
      return
    }

    httpServer.close((error) => {
      if (error) {
        console.error(`HTTP server shutdown failed after ${signal}.`)
        process.exitCode = 1
      }
      closeRuntimeResources().then(resolve)
    })
  })

  return shutdownPromise
}

function registerShutdownHandlers() {
  if (shutdownHandlersRegistered) return
  shutdownHandlersRegistered = true
  process.once('SIGINT', () => { void shutdown('SIGINT') })
  process.once('SIGTERM', () => { void shutdown('SIGTERM') })
}

function reportStartupFailure() {
  console.error('HELATRAK server startup failed. Check the hosting configuration.')
  process.exitCode = 1
}

export function startServer() {
  if (startPromise) return startPromise

  let candidate
  try {
    candidate = app.listen(PORT, '0.0.0.0')
  } catch (error) {
    startPromise = closeRuntimeResources().then(() => { throw error })
    return startPromise
  }

  httpServer = candidate
  startPromise = new Promise((resolve, reject) => {
    const onListening = () => {
      candidate.removeListener('error', onError)
      registerShutdownHandlers()
      console.log(`HELATRAK API listening on http://0.0.0.0:${PORT}`)
      resolve(candidate)
    }
    const onError = (error) => {
      candidate.removeListener('listening', onListening)
      if (httpServer === candidate) httpServer = null
      closeRuntimeResources().then(() => reject(error))
    }

    candidate.once('error', onError)
    candidate.once('listening', onListening)
  })

  return startPromise
}

if (isMainModule) {
  startServer().catch(reportStartupFailure)
}

export { app, redactSensitiveQueryParams }
