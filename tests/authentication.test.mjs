import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import Database from 'better-sqlite3'
import { startApp, api, register } from './helpers.mjs'

const { base, server, dbPath } = await startApp({ SEED_DEMO: '1' })
const db = new Database(dbPath)
after(() => {
  db.close()
  server.close()
})

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

test('registration and login use SQLite users with securely hashed passwords', async () => {
  const email = `auth-${Date.now()}@test.co.ke`
  const account = await register(base, { email, password: 'secure-pass-123' })
  const user = db.prepare('SELECT email, password_hash FROM users WHERE email = ?').get(email)
  assert.equal(user.email, email)
  assert.notEqual(user.password_hash, 'secure-pass-123')
  assert.match(user.password_hash, /^[a-f0-9]{32}:[a-f0-9]{128}$/)

  const invalid = await api(base, 'POST', '/api/auth/login', {
    body: { email, password: 'wrong-password' },
  })
  assert.equal(invalid.status, 401)

  const login = await api(base, 'POST', '/api/auth/login', {
    body: { email, password: 'secure-pass-123', userId: 999999, businessId: account.business.id },
  })
  assert.equal(login.status, 200)
  assert.equal(login.data.business.id, account.business.id)
})

test('development demo accepts admin username and password', async () => {
  const login = await api(base, 'POST', '/api/auth/login', {
    body: { email: 'admin', password: 'admin' },
  })
  assert.equal(login.status, 200)
  assert.equal(login.data.business.name, 'Nakuru Mart Ltd')
})

test('registration requires a valid business name before creating an account', async () => {
  const email = `missing-business-${Date.now()}@test.co.ke`
  const response = await api(base, 'POST', '/api/auth/register', {
    body: {
      ownerName: 'Test Owner',
      email,
      password: 'secure-pass-123',
    },
  })

  test('registration requires an email address and password before creating an account', async (t) => {
    const cases = [
      ['email', { email: '' }, /valid email address/i],
      ['password', { password: '' }, /password must be at least 6 characters/i],
    ]
    for (const [label, overrides, expected] of cases) {
      await t.test(label, async () => {
        const email = `missing-${label}-${Date.now()}@test.co.ke`
        const response = await api(base, 'POST', '/api/auth/register', {
          body: {
            businessName: 'Test Business',
            ownerName: 'Test Owner',
            email,
            password: 'secure-pass-123',
            ...overrides,
          },
        })
        assert.equal(response.status, 400)
        assert.match(response.data.error, expected)
        assert.equal(db.prepare('SELECT id FROM users WHERE email = ?').get(email), undefined)
      })
    }
  })

  assert.equal(response.status, 400)
  assert.match(response.data.error, /business name is required/i)
  assert.equal(db.prepare('SELECT id FROM users WHERE email = ?').get(email), undefined)
})

test('session scope ignores frontend-supplied user and business identifiers', async () => {
  const accountA = await register(base, { businessName: 'Session Scope A' })
  const accountB = await register(base, { businessName: 'Session Scope B' })

  const response = await fetch(`${base}/api/bootstrap`, {
    headers: {
      Authorization: `Bearer ${accountA.token}`,
      'X-Business-ID': String(accountB.business.id),
      'X-User-ID': '999999',
    },
  })
  assert.equal(response.status, 200)
  const bootstrap = await response.json()
  assert.equal(bootstrap.business.id, accountA.business.id)

  const forgedLogin = await api(base, 'POST', '/api/auth/login', {
    body: {
      email: accountA.business.email,
      password: 'secret123',
      businessId: accountB.business.id,
      userId: 999999,
    },
  })
  assert.equal(forgedLogin.status, 403)
})

test('expired sessions are rejected even when stored as ISO timestamps', async () => {
  const account = await register(base)
  const expiredAt = new Date(Date.now() - 60_000).toISOString()
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
    .run(expiredAt, tokenHash(account.token))

  const response = await api(base, 'GET', '/api/bootstrap', { token: account.token })
  assert.equal(response.status, 401)
})

test('logout revokes the SQLite session and prevents further API access', async () => {
  const account = await register(base)
  const logout = await api(base, 'POST', '/api/auth/logout', { token: account.token })
  assert.equal(logout.status, 200)
  assert.equal(db.prepare('SELECT id FROM sessions WHERE token_hash = ?').get(tokenHash(account.token)), undefined)

  const afterLogout = await api(base, 'GET', '/api/bootstrap', { token: account.token })
  assert.equal(afterLogout.status, 401)
})
