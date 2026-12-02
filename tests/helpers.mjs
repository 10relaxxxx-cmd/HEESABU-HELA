// Shared harness for the HESABU HELA API test suite.
// Env MUST be set before the server module is imported (it opens the DB at load).
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import crypto from 'node:crypto'

export async function startApp(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-test-'))
  process.env.DB_PATH = path.join(dir, 'test.db')
  process.env.DB_PROVIDER = 'sqlite'
  process.env.AUTH_PROVIDER = 'express'
  process.env.SEED_DEMO = '0' // never seed demo data in tests
  process.env.NODE_ENV = 'test'
  process.env.MPESA_SIM_DELAY_MS = process.env.MPESA_SIM_DELAY_MS || '60000' // sim must not auto-complete mid-test
  for (const key of [
    'DARAJA_ENV',
    'DARAJA_CONSUMER_KEY',
    'DARAJA_CONSUMER_SECRET',
    'DARAJA_SHORTCODE',
    'DARAJA_PASSKEY',
    'DARAJA_CALLBACK_URL',
    'DARAJA_CALLBACK_SECRET',
  ]) delete process.env[key]
  process.env.DARAJA_CALLBACK_SECRET = 'test-callback-secret-0123456789abcdef'
  Object.assign(process.env, extraEnv)

  const { app } = await import('../server/index.js')
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, server, dbPath: process.env.DB_PATH }
}

export async function api(base, method, urlPath, { token, body } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  let data = null
  try {
    data = await res.json()
  } catch {
    /* non-JSON */
  }
  return { status: res.status, data }
}

export function registerBody(overrides = {}) {
  return {
    businessName: 'Test Biz',
    ownerName: 'Test Owner',
    email: `t${crypto.randomBytes(6).toString('hex')}@test.co.ke`,
    phone: '0712345678',
    password: 'secret123',
    businessType: 'retail_shop',
    ...overrides,
  }
}

export async function register(base, overrides = {}) {
  const r = await api(base, 'POST', '/api/auth/register', { body: registerBody(overrides) })
  if (r.status !== 201) throw new Error(`register failed: ${r.status} ${JSON.stringify(r.data)}`)
  return r.data // { token, business, trialEndsAt, plan }
}

export async function createProduct(base, token, overrides = {}) {
  const r = await api(base, 'POST', '/api/products', {
    token,
    body: {
      name: 'Test Product',
      sku: 'TP-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
      cost_price: 50,
      selling_price: 100,
      ...overrides,
    },
  })
  if (r.status !== 201) throw new Error(`createProduct failed: ${r.status} ${JSON.stringify(r.data)}`)
  return r.data
}

export async function setStock(base, token, productId, quantity, branchId = null) {
  return api(base, 'POST', '/api/inventory/adjust', {
    token,
    body: { productId, movementType: 'initial', quantity, branchId },
  })
}
