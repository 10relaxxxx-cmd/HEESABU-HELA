import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { startApp, api } from './helpers.mjs'

const userId = '9acbb097-2f2f-4fb9-8818-8a5e5e2a53c0'
const businessId = '4c4ae646-f95c-4c8b-9890-81871d8a903f'
const branchId = 'b15915e9-babd-4e31-b922-32aa2505dbb2'
const planId = 'af5a177f-e375-4bdf-bc89-7489c37d5640'
const membership = {
  id: '765ace13-b577-4c3f-a932-6e05f16d3e2f',
  business_id: businessId,
  user_id: userId,
  email: 'member@example.test',
  full_name: 'Test Member',
  role: 'cashier',
  status: 'active',
  created_at: '2026-01-01T00:00:00Z',
}
const rows = {
  '/rest/v1/business_members': [membership],
  '/rest/v1/businesses': [{
    id: businessId,
    name: 'Supabase Test Business',
    business_type: 'retail_shop',
    currency: 'KES',
    timezone: 'Africa/Nairobi',
    allow_negative_stock: false,
  }],
  '/rest/v1/branches': [{
    id: branchId,
    business_id: businessId,
    name: 'Main Branch',
    is_default: true,
    is_active: true,
  }],
  '/rest/v1/profiles': [{
    id: userId,
    full_name: 'Test Member',
    email: 'member@example.test',
    phone: null,
    avatar_url: null,
  }],
  '/rest/v1/subscriptions': [{
    id: '76396f34-ae73-441a-a129-0ae03fcb177e',
    business_id: businessId,
    plan_id: planId,
    status: 'trial',
    trial_ends_at: '2099-01-01T00:00:00Z',
    current_period_start: null,
    current_period_end: null,
  }],
  '/rest/v1/plans': [{
    id: planId,
    name: 'Mwananchi Business',
    monthly_price_kes: 720,
    max_users: 5,
    max_branches: 2,
    is_active: true,
  }],
}

const mockSupabase = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  res.setHeader('Content-Type', 'application/json')
  if (url.pathname === '/auth/v1/user') {
    if (req.headers.authorization !== 'Bearer valid-access-token') {
      res.writeHead(401)
      res.end(JSON.stringify({ message: 'invalid token' }))
      return
    }
    res.end(JSON.stringify({ id: userId, email: 'member@example.test', user_metadata: {} }))
    return
  }
  res.end(JSON.stringify(rows[url.pathname] ?? []))
})
mockSupabase.listen(0, '127.0.0.1')
await new Promise((resolve) => mockSupabase.once('listening', resolve))

const supabaseUrl = `http://127.0.0.1:${mockSupabase.address().port}`
const { base, server } = await startApp({
  AUTH_PROVIDER: 'supabase',
  SUPABASE_URL: supabaseUrl,
  SUPABASE_ANON_KEY: 'test-anon-key',
})

after(() => {
  server.close()
  mockSupabase.close()
})

test('Express validates Supabase JWTs and bootstraps PostgreSQL membership context', async () => {
  const response = await api(base, 'GET', '/api/bootstrap', { token: 'valid-access-token' })
  assert.equal(response.status, 200)
  assert.equal(response.data.business.id, businessId)
  assert.equal(response.data.membership.role, 'cashier')
  assert.equal(response.data.branches[0].id, branchId)
  assert.equal(response.data.plan.id, planId)

  const invalidToken = await api(base, 'GET', '/api/bootstrap', { token: 'invalid-access-token' })
  assert.equal(invalidToken.status, 401)
})

test('Supabase authentication rejects caller-selected businesses or branches without membership', async () => {
  const businessResponse = await fetch(`${base}/api/bootstrap`, {
    headers: {
      Authorization: 'Bearer valid-access-token',
      'X-Business-ID': '0e8e91d8-6bb9-4ac7-a2d9-03d7bdd8a160',
    },
  })
  assert.equal(businessResponse.status, 403)

  const branchResponse = await fetch(`${base}/api/bootstrap`, {
    headers: {
      Authorization: 'Bearer valid-access-token',
      'X-Branch-ID': '0e8e91d8-6bb9-4ac7-a2d9-03d7bdd8a160',
    },
  })
  assert.equal(branchResponse.status, 403)
})
