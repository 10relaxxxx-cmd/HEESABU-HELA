import assert from 'node:assert/strict'
import test from 'node:test'
import { createMariaDbAuth } from '../server/mariadb/auth.js'

const fixedNow = new Date('2026-02-03T04:05:06.000Z')
const plan = { id: 7, name: 'Business', is_active: 1 }
const business = { id: 42, name: 'Google shop' }

function fakeGoogleDatabase({
  googleUsers = [],
  emailUsers = [],
  userById = [],
  memberships = [],
  sessions = [],
  plans = [plan],
  businesses = [business],
  oauthStates = [],
  duplicateOnUpdate = false,
} = {}) {
  const state = { writes: [], selected: [], commits: 0, rollbacks: 0 }

  const select = async (sql, values = []) => {
    state.selected.push({ sql, values })
    if (sql.includes('FROM users WHERE google_sub')) return googleUsers
    if (sql.includes('FROM users WHERE email')) return emailUsers
    if (sql.includes('FROM users WHERE id =')) return userById
    if (sql.includes('FROM sessions AS session')) return sessions
    if (sql.includes('FROM business_members')) return memberships
    if (sql.includes('FROM plans WHERE is_active')) return plans
    if (sql.includes('FROM businesses WHERE id')) return businesses
    if (sql.includes('FROM google_oauth_states')) return oauthStates
    return []
  }
  const execute = async (sql, values = []) => {
    state.writes.push({ sql, values })
    if (duplicateOnUpdate && sql.startsWith('UPDATE users SET google_sub')) {
      throw Object.assign(new Error('duplicate key'), { code: 'DUPLICATE_RECORD' })
    }
    if (sql.startsWith('INSERT INTO users')) return { insertId: 11, affectedRows: 1 }
    if (sql.startsWith('INSERT INTO businesses')) return { insertId: 42, affectedRows: 1 }
    return { insertId: 1, affectedRows: 1 }
  }
  const database = {
    select,
    execute,
    async transaction(operation) {
      try {
        const result = await operation({ select, execute })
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

function registration() {
  return {
    businessName: 'Google shop',
    ownerName: 'Google Owner',
    phone: '0712345678',
    businessType: 'retail_shop',
    location: 'Nairobi',
  }
}

test('Google registration creates a verified account and session without email OTP', async () => {
  const { database, state } = fakeGoogleDatabase()
  const auth = createMariaDbAuth(database, {
    now: () => new Date(fixedNow),
    createToken: () => 'google-session-token',
  })

  const result = await auth.authenticateGoogle({
    googleSub: 'google-sub-123',
    email: 'google.owner@example.test',
    fullName: 'Google Owner',
    intent: 'register',
    registration: registration(),
  })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.registration, true)
  assert.equal(result.business.id, 42)
  const userInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO users'))
  assert.match(userInsert.sql, /password_hash, full_name, phone, email_verified, google_sub/)
  assert.match(userInsert.sql, /VALUES \(\?, NULL, \?, \?, 1, \?, NULL, NULL, 0, NULL\)/)
  assert.deepEqual(userInsert.values, [
    'google.owner@example.test',
    'Google Owner',
    '0712345678',
    'google-sub-123',
  ])
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), true)
  assert.equal(state.writes.some(({ sql }) => sql.includes('email_otp_hash = ?')), false)
  assert.equal(state.commits, 1)
  assert.equal(state.rollbacks, 0)
})

test('Google registration creates an onboarding placeholder when business details are absent', async () => {
  const { database, state } = fakeGoogleDatabase()
  const auth = createMariaDbAuth(database, {
    now: () => new Date(fixedNow),
    createToken: () => 'google-session-token',
  })

  const result = await auth.authenticateGoogle({
    googleSub: 'google-sub-no-details',
    email: 'google.owner@example.test',
    fullName: 'Google Owner',
    intent: 'register',
    registration: null,
  })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.onboardingRequired, true)
  const businessInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO businesses'))
  assert.deepEqual(businessInsert.values, [
    'Google Business (Onboarding)',
    'general_retail',
    null,
    'google.owner@example.test',
    null,
  ])
})

test('Google login authenticates by stable subject and does not create another account', async () => {
  const googleUsers = [{
    id: 11,
    email: 'google.owner@example.test',
    email_verified: 1,
    google_sub: 'google-sub-123',
  }]
  const memberships = [{ business_id: 42, status: 'active' }]
  const { database, state } = fakeGoogleDatabase({ googleUsers, memberships })
  const auth = createMariaDbAuth(database, { createToken: () => 'google-session-token' })

  const result = await auth.authenticateGoogle({
    googleSub: 'google-sub-123',
    email: 'google.owner@example.test',
    fullName: 'Google Owner',
    intent: 'login',
  })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.token, 'google-session-token')
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO users')), false)
  assert.equal(state.writes.filter(({ sql }) => sql.includes('INSERT INTO sessions')).length, 1)
})

test('Google login cannot auto-link an email/password account by matching email', async () => {
  const { database, state } = fakeGoogleDatabase({
    emailUsers: [{ id: 99 }],
  })
  const auth = createMariaDbAuth(database)

  const result = await auth.authenticateGoogle({
    googleSub: 'new-google-sub',
    email: 'existing@example.test',
    fullName: 'Existing User',
    intent: 'login',
  })

  assert.deepEqual(result, { kind: 'email_conflict' })
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO users')), false)
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('Google identity linking requires an authenticated user and rejects identities owned elsewhere', async () => {
  const { database, state } = fakeGoogleDatabase({
    userById: [{ id: 11, email: 'owner@example.test', google_sub: null }],
    memberships: [{ business_id: 42 }],
    sessions: [{ id: 20 }],
    googleUsers: [{ id: 99, google_sub: 'google-sub-123' }],
  })
  const auth = createMariaDbAuth(database)

  const result = await auth.linkGoogleIdentity({
    userId: 11,
    sessionId: 20,
    googleSub: 'google-sub-123',
    email: 'google@example.test',
  })

  assert.deepEqual(result, { kind: 'identity_conflict' })
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('UPDATE users SET google_sub')), false)
})

test('Google identity linking rejects email-only account merges and links after session proof', async () => {
  const collision = fakeGoogleDatabase({
    userById: [{ id: 11, email: 'owner@example.test', google_sub: null }],
    memberships: [{ business_id: 42 }],
    sessions: [{ id: 20 }],
    emailUsers: [{ id: 99 }],
  })
  const collisionAuth = createMariaDbAuth(collision.database)
  assert.deepEqual(await collisionAuth.linkGoogleIdentity({
    userId: 11,
    sessionId: 20,
    googleSub: 'google-sub-123',
    email: 'other-account@example.test',
  }), { kind: 'email_conflict' })

  const linked = fakeGoogleDatabase({
    userById: [{ id: 11, email: 'owner@example.test', google_sub: null }],
    memberships: [{ business_id: 42 }],
    sessions: [{ id: 20 }],
    emailUsers: [{ id: 11 }],
  })
  const linkedAuth = createMariaDbAuth(linked.database)
  assert.deepEqual(await linkedAuth.linkGoogleIdentity({
    userId: 11,
    sessionId: 20,
    googleSub: 'google-sub-123',
    email: 'owner@example.test',
  }), { kind: 'linked' })
  assert.ok(linked.state.writes.some(({ sql, values }) =>
    sql.startsWith('UPDATE users SET google_sub') && values[0] === 'google-sub-123' && values[1] === 11))
  assert.ok(linked.state.writes.some(({ sql, values }) =>
    sql.startsWith('INSERT INTO audit_logs') && values.includes('auth.google_link')))
})

test('Google OAuth state is stored hashed, expires, and is consumed transactionally', async () => {
  const { database, state } = fakeGoogleDatabase({
    oauthStates: [{
      state_hash: 'state-hash',
      nonce_hash: 'nonce-hash',
      code_verifier: 'pkce-verifier',
      intent: 'register',
      user_id: null,
      session_id: null,
      business_name: 'Google shop',
      owner_name: 'Google Owner',
      frontend_origin: 'https://kinyua.co.ke',
    }],
  })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow) })

  await auth.createGoogleOAuthState({
    stateHash: 'state-hash',
    nonceHash: 'nonce-hash',
    codeVerifier: 'pkce-verifier',
    intent: 'register',
    registration: registration(),
    frontendOrigin: 'https://kinyua.co.ke',
  })
  const stateInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO google_oauth_states'))
  assert.equal(stateInsert.values[0], 'state-hash')
  assert.equal(stateInsert.values[1], 'nonce-hash')
  assert.equal(stateInsert.values[2], 'pkce-verifier')
  assert.equal(stateInsert.values[11], 'https://kinyua.co.ke')
  assert.match(stateInsert.sql, /expires_at\)/)

  const consumed = await auth.consumeGoogleOAuthState('state-hash')
  assert.equal(consumed.code_verifier, 'pkce-verifier')
  assert.match(state.selected.at(-1).sql, /expires_at > UTC_TIMESTAMP\(3\)/)
  assert.ok(state.writes.some(({ sql, values }) =>
    sql.startsWith('DELETE FROM google_oauth_states') && values[0] === 'state-hash'))
})
