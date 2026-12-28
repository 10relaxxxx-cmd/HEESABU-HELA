import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { createMariaDbAuth } from '../server/mariadb/auth.js'

const fixedNow = new Date('2026-01-02T03:04:05.000Z')
const token = 'session-token-for-test-only'
const plan = {
  id: 7,
  name: 'Mwananchi Business',
  monthly_price_kes: 720,
  is_active: 1,
  sort_order: 3,
}
const business = { id: 42, name: 'Test shop', allow_negative_stock: 0 }

function fakeDatabase({
  existingUsers = [],
  users = [],
  plans = [plan],
  memberships = [],
  businesses = [business],
  subscriptions = [],
  branches = [],
  owners = [],
  recentlySent = false,
  failOnSql,
} = {}) {
  const state = { writes: [], commits: 0, rollbacks: 0, selected: [] }
  const selectRows = async (sql, values = []) => {
    state.selected.push({ sql, values })
    if (sql.includes('FROM users WHERE email')) return users.length ? users : existingUsers
    if (sql.includes('FROM users AS user WHERE user.email')) return users.length ? users : existingUsers
    if (sql.includes('email_otp_sent_at > DATE_SUB')) {
      return [{ recently_sent: recentlySent ? 1 : 0, retry_after_seconds: recentlySent ? 37 : 0 }]
    }
    if (sql.includes('FROM plans WHERE is_active')) return plans
    if (sql.includes('FROM businesses AS business')) return businesses
    if (sql.includes('FROM business_members AS member')) {
      return memberships.filter((member) => !values[1] || member.business_id === values[1])
    }
    if (sql.includes('FROM businesses WHERE id')) return businesses
    if (sql.includes('FROM branches WHERE business_id')) return branches
    if (sql.includes('FROM subscriptions WHERE business_id')) return subscriptions
    if (sql.includes('FROM plans WHERE id')) return plans
    if (sql.includes('FROM business_members WHERE business_id')) return owners
    if (sql.includes('FROM sessions AS session')) return [{
      id: 9,
      user_id: 11,
      business_id: 42,
      role: 'owner',
      status: 'active',
    }]
    if (sql.includes('SELECT role FROM business_members')) return [{ role: 'owner' }]
    if (sql.includes('FROM payment_transactions')) return []
    return []
  }
  const execute = async (sql, values = []) => {
    if (sql === failOnSql) throw new Error('injected test failure')
    state.writes.push({ sql, values })
    if (sql.startsWith('INSERT INTO users')) return { insertId: 11, affectedRows: 1 }
    if (sql.startsWith('INSERT INTO businesses')) return { insertId: 42, affectedRows: 1 }
    if (sql.startsWith('INSERT INTO payment_transactions')) return { insertId: 1, affectedRows: 1 }
    return { insertId: 1, affectedRows: 1 }
  }
  const database = {
    async select(sql, values) {
      return selectRows(sql, values)
    },
    async execute(sql, values) {
      return execute(sql, values)
    },
    async transaction(operation) {
      const tx = {
        select: selectRows,
        execute,
      }
      try {
        const result = await operation(tx)
        state.commits += 1
        return result
      } catch (error) {
        state.rollbacks += 1
        throw error
      }
    },
  }
  return { database, state }
}

function registrationInput() {
  return {
    businessName: 'Test shop',
    ownerName: 'Test Owner',
    email: 'owner@example.test',
    phone: '',
    passwordHash: 'salt:hash',
    businessType: 'general_retail',
    location: '',
    emailOtpHash: 'a'.repeat(64),
  }
}

test('MariaDB registration atomically creates a pending owner, trial, and one-time code hash', async () => {
  const { database, state } = fakeDatabase()
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow), createToken: () => token })
  const result = await auth.register(registrationInput())

  assert.equal(result.kind, 'pending_verification')
  assert.equal(result.business.id, 42)
  assert.equal(result.plan.id, 7)
  assert.equal(result.trialStartedAt, fixedNow.toISOString())
  assert.equal(result.trialEndsAt, '2026-01-09T03:04:05.000Z')
  assert.equal(
    Date.parse(result.trialEndsAt) - Date.parse(result.trialStartedAt),
    7 * 24 * 60 * 60 * 1000,
  )
  const subscriptionInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO subscriptions'))
  assert.equal(subscriptionInsert.values[2], '2026-01-09 03:04:05.000')
  assert.equal(subscriptionInsert.values[3], '2026-01-02 03:04:05.000')
  assert.equal(state.commits, 1)
  assert.equal(state.rollbacks, 0)

  const memberInsert = state.writes.find(({ sql }) => sql.includes('INSERT INTO business_members'))
  assert.deepEqual(memberInsert.values.slice(0, 4), [42, 11, 'owner@example.test', 'Test Owner'])
  assert.match(memberInsert.sql, /'owner', 'active'/)

  const userInsert = state.writes.find(({ sql }) => sql.includes('INSERT INTO users'))
  assert.equal(userInsert.values[4], 'a'.repeat(64))
  assert.equal(userInsert.values[5], '2026-01-02 03:14:05.000')
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('MariaDB registration reports duplicate email without creating a partial account', async () => {
  const { database, state } = fakeDatabase({ existingUsers: [{ id: 1 }] })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow) })

  assert.deepEqual(await auth.register(registrationInput()), { kind: 'duplicate_email' })
  assert.equal(state.writes.length, 0)
  assert.equal(state.commits, 0)
  assert.equal(state.rollbacks, 1)
})

test('MariaDB registration rolls back when any dependent creation fails', async () => {
  const { database, state } = fakeDatabase({
    failOnSql: `INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)`,
  })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow), createToken: () => token })

  await assert.rejects(auth.register(registrationInput()), /injected test failure/)
  assert.equal(state.commits, 0)
  assert.equal(state.rollbacks, 1)
})

test('MariaDB login requires a verified email, password, and active membership before creating a session', async () => {
  const users = [{ id: 11, email: 'owner@example.test', password_hash: 'stored-hash', email_verified: 1 }]
  const memberships = [{ id: 4, business_id: 42, user_id: 11, role: 'owner', status: 'active' }]
  const { database, state } = fakeDatabase({ users, memberships })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow), createToken: () => token })
  const verifyPassword = (password, hash) => password === 'correct' && hash === 'stored-hash'

  const invalid = await auth.login({
    email: 'owner@example.test',
    password: 'wrong',
    businessId: null,
    verifyPassword,
  })
  assert.deepEqual(invalid, { kind: 'invalid_credentials' })
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)

  const authenticated = await auth.login({
    email: 'owner@example.test',
    password: 'correct',
    businessId: 42,
    verifyPassword,
  })
  assert.equal(authenticated.kind, 'authenticated')
  assert.equal(authenticated.token, token)
  assert.equal(state.writes.filter(({ sql }) => sql.includes('INSERT INTO sessions')).length, 1)
})

test('MariaDB login refuses an unverified email before creating a session', async () => {
  const users = [{ id: 11, email: 'owner@example.test', password_hash: 'stored-hash', email_verified: 0 }]
  const { database, state } = fakeDatabase({ users })
  const auth = createMariaDbAuth(database)
  const result = await auth.login({
    email: 'owner@example.test',
    password: 'correct',
    businessId: null,
    verifyPassword: () => true,
  })

  assert.deepEqual(result, { kind: 'email_unverified' })
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('MariaDB email verification creates a session only after a valid code hash', async () => {
  const codeHash = crypto.createHmac('sha256', 'test-key').update('owner@example.test\u0000123456').digest('hex')
  const users = [{
    id: 11,
    email: 'owner@example.test',
    email_verified: 0,
    email_otp_hash: codeHash,
    email_otp_current: 1,
    email_otp_attempts: 0,
  }]
  const memberships = [{ id: 4, business_id: 42, user_id: 11, role: 'owner', status: 'active' }]
  const { database, state } = fakeDatabase({ users, memberships })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow), createToken: () => token })

  const result = await auth.verifyEmail({ email: 'owner@example.test', codeHash })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.token, token)
  assert.ok(state.writes.some(({ sql }) => sql.includes('SET email_verified = 1')))
  assert.ok(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')))
})

test('MariaDB invalid email codes increment attempts without creating sessions', async () => {
  const users = [{
    id: 11,
    email: 'owner@example.test',
    email_verified: 0,
    email_otp_hash: 'a'.repeat(64),
    email_otp_current: 1,
    email_otp_attempts: 0,
  }]
  const { database, state } = fakeDatabase({ users })
  const auth = createMariaDbAuth(database)

  const result = await auth.verifyEmail({ email: 'owner@example.test', codeHash: 'b'.repeat(64) })

  assert.deepEqual(result, { kind: 'invalid_code' })
  assert.ok(state.writes.some(({ sql, values }) => sql.includes('SET email_otp_attempts = ?') && values[0] === 1))
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('MariaDB expired email codes are cleared without verifying or creating a session', async () => {
  const users = [{
    id: 11,
    email: 'owner@example.test',
    email_verified: 0,
    email_otp_hash: 'a'.repeat(64),
    email_otp_current: 0,
    email_otp_attempts: 0,
  }]
  const { database, state } = fakeDatabase({ users })
  const auth = createMariaDbAuth(database)

  assert.deepEqual(await auth.verifyEmail({ email: 'owner@example.test', codeHash: 'a'.repeat(64) }), {
    kind: 'expired_code',
  })
  assert.ok(state.writes.some(({ sql }) => sql.includes('SET email_otp_hash = NULL')))
  assert.equal(state.writes.some(({ sql }) => sql.includes('SET email_verified = 1')), false)
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('MariaDB resend persists only a hash and applies the resend interval', async () => {
  const users = [{ id: 11, email: 'owner@example.test', email_verified: 0 }]
  const { database, state } = fakeDatabase({ users })
  const auth = createMariaDbAuth(database)

  const result = await auth.resendEmailOtp({ email: 'owner@example.test', codeHash: 'c'.repeat(64) })

  assert.deepEqual(result, { kind: 'accepted', shouldSend: true })
  const update = state.writes.find(({ sql }) => sql.includes('SET email_otp_hash = ?'))
  assert.equal(update.values[0], 'c'.repeat(64))
  const expiryUpdate = state.writes.find(({ sql }) => sql.includes('email_otp_expires_at = DATE_ADD'))
  assert.match(expiryUpdate.sql, /INTERVAL 10 MINUTE/)
  const throttleQuery = state.selected.find(({ sql }) => sql.includes('email_otp_sent_at > DATE_SUB'))
  assert.match(throttleQuery.sql, /DATE_SUB\(UTC_TIMESTAMP\(3\), INTERVAL 1 MINUTE\)/)
})

test('MariaDB OTP resend returns the remaining cooldown without replacing the code', async () => {
  const users = [{ id: 11, email: 'owner@example.test', email_verified: 0 }]
  const { database, state } = fakeDatabase({ users, recentlySent: true })
  const auth = createMariaDbAuth(database)

  assert.deepEqual(await auth.resendEmailOtp({
    email: 'owner@example.test',
    codeHash: 'c'.repeat(64),
  }), { kind: 'rate_limited', retryAfterSeconds: 37 })
  assert.equal(state.writes.length, 0)
})

test('MariaDB session lookup enforces server-side expiry and active business membership', async () => {
  const { database, state } = fakeDatabase()
  const auth = createMariaDbAuth(database)

  assert.equal((await auth.findSession(token)).id, 9)
  const query = state.selected.find(({ sql }) => sql.includes('FROM sessions AS session'))
  assert.match(query.sql, /session\.expires_at > UTC_TIMESTAMP\(3\)/)
  assert.match(query.sql, /member\.status = 'active'/)
  assert.equal(query.values[0], crypto.createHash('sha256').update(token).digest('hex'))
})

test('MariaDB logout revokes only the authenticated user session and bootstrap is tenant-scoped', async () => {
  const { database, state } = fakeDatabase({
    branches: [{ id: 5, business_id: 42 }],
    subscriptions: [{ id: 3, business_id: 42, plan_id: 7 }],
    owners: [{ id: 4, business_id: 42, user_id: 11, role: 'owner', status: 'active' }],
  })
  const auth = createMariaDbAuth(database)

  await auth.logout({ id: 9, user_id: 11, business_id: 42 })
  const deletion = state.writes[0]
  assert.match(deletion.sql, /DELETE FROM sessions WHERE id = \? AND user_id = \? AND business_id = \?/)
  assert.deepEqual(deletion.values, [9, 11, 42])

  const context = await auth.getBootstrap({ user_id: 11, business_id: 42 })
  assert.equal(context.business.id, 42)
  assert.equal(context.branches[0].business_id, 42)
  assert.equal(context.member.user_id, 11)
  const memberQuery = state.selected.find(({sql}) => sql.includes('FROM business_members WHERE business_id'))
  assert.match(memberQuery.sql, /user_id = \? AND status = 'active'/)
  assert.deepEqual(memberQuery.values, [42,11])
  const businessQuery = state.selected.find(({ sql }) => sql.includes('FROM businesses AS business'))
  assert.match(businessQuery.sql, /member\.user_id = \?/)
  assert.deepEqual(businessQuery.values, [42, 11])
})
