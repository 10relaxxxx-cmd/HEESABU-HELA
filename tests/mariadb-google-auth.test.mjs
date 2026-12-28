import assert from 'node:assert/strict'
import test from 'node:test'
import { createGoogleOAuthService } from '../server/google-oauth.js'
import { googleCallbackRedirect } from '../server/google-redirect.js'
import { createMariaDbAuth, GOOGLE_ONBOARDING_BUSINESS_NAME } from '../server/mariadb/auth.js'
import { sendRegistrationOtp } from '../server/registration-otp.js'

const fixedNow = new Date('2026-02-03T04:05:06.000Z')
const plan = { id: 7, name: 'Business', is_active: 1 }
const placeholderBusiness = { id: 42, name: GOOGLE_ONBOARDING_BUSINESS_NAME }
const pendingUser = {
  id: 11,
  email: 'google.owner@example.test',
  full_name: 'Google Owner',
  phone: null,
  email_verified: 0,
  google_sub: 'google-sub-123',
}

function fakeGoogleDatabase({
  googleUsers = [],
  emailUsers = [],
  emailOtpUsers = [],
  userById = [pendingUser],
  memberships = [],
  sessions = [],
  plans = [plan],
  businesses = [placeholderBusiness],
  oauthStates = [],
  duplicateOnUpdate = false,
} = {}) {
  const state = { writes: [], selected: [], commits: 0, rollbacks: 0 }

  const select = async (sql, values = []) => {
    state.selected.push({ sql, values })
    if (sql.includes('FROM users WHERE google_sub')) return googleUsers
    if (sql.includes('FROM users WHERE email')) return emailUsers
    if (sql.includes('FROM users AS user')) return emailOtpUsers.length ? emailOtpUsers : userById
    if (sql.includes('FROM users') && sql.includes('WHERE id =')) return userById
    if (sql.includes('FROM sessions AS session')) return sessions
    if (sql.includes('FROM business_members')) return memberships
    if (sql.includes('FROM plans WHERE is_active')) return plans
    if (sql.includes('FROM businesses WHERE id')) return businesses
    if (sql.includes('FROM businesses AS business')) return businesses
    if (sql.includes('FROM google_oauth_states')) return oauthStates
    return []
  }
  const execute = async (sql, values = []) => {
    state.writes.push({ sql, values })
    if (duplicateOnUpdate && sql.startsWith('UPDATE users SET google_sub')) {
      throw Object.assign(new Error('duplicate key'), { code: 'DUPLICATE_RECORD' })
    }
    if (/^UPDATE businesses\s+SET name = \?/.test(sql)) {
      if (businesses[0]) businesses[0].name = values[0]
      if (memberships[0]) memberships[0].name = values[0]
    }
    if (sql.startsWith('INSERT INTO users')) {
      const user = {
        id: 11,
        email: values[0],
        full_name: values[1],
        phone: null,
        email_verified: 0,
        google_sub: values[2],
        email_otp_hash: null,
        email_otp_attempts: 0,
      }
      googleUsers.push(user)
      emailUsers.push(user)
      userById.push(user)
      emailOtpUsers.push(user)
      return { insertId: 11, affectedRows: 1 }
    }
    if (sql.startsWith('INSERT INTO businesses')) {
      businesses[0] = { id: 42, name: values[0], business_type: values[1], phone: values[2] }
      return { insertId: 42, affectedRows: 1 }
    }
    if (sql.startsWith('INSERT INTO business_members')) {
      memberships.push({
        id: 8,
        business_id: values[0],
        user_id: values[1],
        role: 'owner',
        status: 'active',
        name: businesses[0]?.name,
        business_name: businesses[0]?.name,
        phone: values[4],
      })
    }
    if (sql.startsWith('UPDATE users SET phone = ?, email_otp_hash = ?')) {
      const user = userById.find(({ id }) => Number(id) === Number(values[3]))
      if (user) {
        user.phone = values[0]
        user.email_otp_hash = values[1]
        user.email_otp_current = 1
      }
    }
    if (sql.includes('UPDATE users SET email_verified = 1')) {
      const user = userById.find(({ id }) => Number(id) === Number(values[0]))
      if (user) user.email_verified = 1
    }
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

test('new verified Google identity stays pending until onboarding and OTP verification', async () => {
  const { database, state } = fakeGoogleDatabase({ userById: [] })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow) })

  const result = await auth.authenticateGoogle({
    googleSub: 'google-sub-123',
    email: 'google.owner@example.test',
    fullName: 'Google Owner',
    intent: 'register',
  })

  assert.deepEqual(result, { kind: 'pending_registration', userId: 11, step: 'onboarding' })
  const userInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO users'))
  assert.match(userInsert.sql, /VALUES \(\?, NULL, \?, NULL, 0, \?, NULL, NULL, 0, NULL\)/)
  assert.deepEqual(userInsert.values, ['google.owner@example.test', 'Google Owner', 'google-sub-123'])
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO businesses')), false)
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('OAuth callback continues through onboarding and OTP before creating a session', async () => {
  const { database, state } = fakeGoogleDatabase({
    userById: [],
    businesses: [],
  })
  const auth = createMariaDbAuth(database, {
    now: () => new Date(fixedNow),
    createToken: () => 'verified-session',
  })
  let persistedState
  let authOptions
  const frontendOrigin = 'https://kinyua.co.ke'
  const config = {
    clientId: 'test-google-client',
    clientSecret: 'test-google-secret',
    redirectUri: 'https://kinyua.co.ke/api/auth/google/callback',
  }
  const oauthAuth = {
    async createGoogleOAuthState(input) {
      persistedState = input
    },
    async consumeGoogleOAuthState(stateHash) {
      if (stateHash !== persistedState.stateHash) return null
      return {
        state_hash: persistedState.stateHash,
        nonce_hash: persistedState.nonceHash,
        code_verifier: persistedState.codeVerifier,
        intent: persistedState.intent,
        user_id: null,
        session_id: null,
        frontend_origin: persistedState.frontendOrigin,
        business_name: null,
        owner_name: null,
        phone: null,
        business_type: null,
        location: null,
      }
    },
    authenticateGoogle: (identity) => auth.authenticateGoogle(identity),
  }
  const client = {
    async generateCodeVerifierAsync() {
      return { codeVerifier: 'pkce-verifier', codeChallenge: 'pkce-challenge' }
    },
    generateAuthUrl(options) {
      authOptions = options
      return `https://accounts.google.com/o/oauth2/v2/auth?state=${options.state}`
    },
    async getToken() {
      return { tokens: { id_token: 'verified-id-token' } }
    },
    async verifyIdToken() {
      return {
        getPayload: () => ({
          iss: 'https://accounts.google.com',
          aud: config.clientId,
          exp: fixedNow.getTime() / 1000 + 300,
          email_verified: true,
          sub: 'google-sub-123',
          email: pendingUser.email,
          name: pendingUser.full_name,
          nonce: authOptions.nonce,
        }),
      }
    },
  }
  const oauth = createGoogleOAuthService({
    auth: oauthAuth,
    client,
    config,
    now: () => fixedNow.getTime(),
  })
  const start = await oauth.start({ intent: 'register', frontendOrigin })
  const callback = await oauth.complete({
    state: start.state,
    cookieState: start.state,
    code: 'authorization-code',
  })

  assert.equal(callback.kind, 'pending_registration')
  assert.equal(
    googleCallbackRedirect(callback, new Set([frontendOrigin])),
    `${frontendOrigin}/business-onboarding?google=pending`
  )
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO sessions')), false)

  const onboardingStatus = await auth.getPendingGoogleRegistration(callback.userId)
  assert.equal(onboardingStatus.step, 'onboarding')
  const otpHash = 'a'.repeat(64)
  const onboarding = await auth.completeGoogleOnboarding({
    userId: callback.userId,
    businessName: 'Google shop',
    phone: '0712345678',
    emailOtpHash: otpHash,
  })
  assert.equal(onboarding.kind, 'pending_verification')
  assert.equal(onboarding.trialStartedAt, fixedNow.toISOString())
  assert.equal(onboarding.trialEndsAt, '2026-02-10T04:05:06.000Z')
  assert.equal(
    Date.parse(onboarding.trialEndsAt) - Date.parse(onboarding.trialStartedAt),
    7 * 24 * 60 * 60 * 1000,
  )
  const subscriptionInsert = state.writes.find(({ sql }) => sql.startsWith('INSERT INTO subscriptions'))
  assert.equal(subscriptionInsert.values[2], '2026-02-10 04:05:06.000')
  assert.equal(subscriptionInsert.values[3], '2026-02-03 04:05:06.000')
  const delivery = await sendRegistrationOtp({
    email: onboarding.email,
    code: '123456',
    emailDelivery: { async send({ to }) {
      assert.equal(to, pendingUser.email)
      return 'sent'
    } },
  })
  assert.equal(delivery.status, 201)
  assert.equal((await auth.getPendingGoogleRegistration(callback.userId)).step, 'verification')
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO sessions')), false)

  const verified = await auth.verifyEmail({ email: onboarding.email, codeHash: otpHash })
  assert.equal(verified.kind, 'authenticated')
  assert.equal(verified.token, 'verified-session')
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO sessions')).length, 1)
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO branches')).length, 1)
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO subscriptions')).length, 1)
})

test('existing verified Google account reaches its existing business without duplicate creation', async () => {
  const existingUser = { ...pendingUser, email_verified: 1 }
  const membership = {
    business_id: 42,
    role: 'owner',
    status: 'active',
    business_name: 'Existing shop',
  }
  const { database, state } = fakeGoogleDatabase({
    googleUsers: [existingUser],
    memberships: [membership],
    businesses: [{ id: 42, name: 'Existing shop' }],
  })
  const auth = createMariaDbAuth(database, { createToken: () => 'existing-session' })

  const result = await auth.authenticateGoogle({
    googleSub: 'google-sub-123',
    email: existingUser.email,
    fullName: 'Updated Provider Name',
    intent: 'register',
  })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.token, 'existing-session')
  assert.equal(result.business.name, 'Existing shop')
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO users')), false)
  assert.equal(state.writes.some(({ sql }) => sql.startsWith('INSERT INTO businesses')), false)
  assert.equal(state.writes.filter(({ sql }) => sql.includes('INSERT INTO sessions')).length, 1)
})

test('an unfinished legacy Google account is returned to onboarding without a session', async () => {
  const existingUser = { ...pendingUser, email_verified: 1 }
  const { database, state } = fakeGoogleDatabase({
    googleUsers: [existingUser],
    memberships: [{
      business_id: 42,
      role: 'owner',
      status: 'active',
      business_name: GOOGLE_ONBOARDING_BUSINESS_NAME,
    }],
    businesses: [placeholderBusiness],
  })
  const auth = createMariaDbAuth(database)

  const result = await auth.authenticateGoogle({
    googleSub: existingUser.google_sub,
    email: existingUser.email,
    fullName: existingUser.full_name,
    intent: 'login',
  })

  assert.deepEqual(result, { kind: 'pending_registration', userId: existingUser.id, step: 'onboarding' })
  assert.ok(state.writes.some(({ sql }) => sql.includes('email_verified = 0')))
  assert.ok(state.writes.some(({ sql }) => sql.startsWith('DELETE FROM sessions')))
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
})

test('Google onboarding requires a business name and valid Kenyan phone before database writes', async () => {
  const { database, state } = fakeGoogleDatabase()
  const auth = createMariaDbAuth(database)

  assert.deepEqual(await auth.completeGoogleOnboarding({
    userId: 11,
    businessName: ' ',
    phone: '0712345678',
    emailOtpHash: 'a'.repeat(64),
  }), { kind: 'invalid_business_name' })
  assert.deepEqual(await auth.completeGoogleOnboarding({
    userId: 11,
    businessName: 'Valid shop',
    phone: 'not-a-phone',
    emailOtpHash: 'a'.repeat(64),
  }), { kind: 'invalid_phone' })
  assert.equal(state.selected.length, 0)
  assert.equal(state.writes.length, 0)
})

test('Google onboarding creates one business and trial, stores only an OTP hash, and creates no session', async () => {
  const { database, state } = fakeGoogleDatabase({ businesses: [] })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow) })

  const result = await auth.completeGoogleOnboarding({
    userId: 11,
    businessName: 'Google shop',
    phone: '0712345678',
    emailOtpHash: 'a'.repeat(64),
  })

  assert.equal(result.kind, 'pending_verification')
  assert.equal(result.email, pendingUser.email)
  assert.equal(result.business.name, 'Google shop')
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO businesses')).length, 1)
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO subscriptions')).length, 1)
  assert.equal(state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)
  const otpUpdate = state.writes.find(({ sql }) => sql.includes('email_otp_hash = ?'))
  assert.equal(otpUpdate.values[1], 'a'.repeat(64))
  assert.equal(state.writes.some(({ values }) => values.includes('123456')), false)
})

test('retries do not create or overwrite an already completed Google business', async () => {
  const membership = {
    id: 8,
    business_id: 42,
    role: 'owner',
    status: 'active',
    name: GOOGLE_ONBOARDING_BUSINESS_NAME,
  }
  const { database, state } = fakeGoogleDatabase({
    memberships: [membership],
    businesses: [{ ...placeholderBusiness }],
  })
  const auth = createMariaDbAuth(database, { now: () => new Date(fixedNow) })
  const first = await auth.completeGoogleOnboarding({
    userId: 11,
    businessName: 'Google shop',
    phone: '0712345678',
    emailOtpHash: 'a'.repeat(64),
  })
  assert.equal(first.kind, 'pending_verification')

  const retry = await auth.completeGoogleOnboarding({
    userId: 11,
    businessName: 'Changed on retry',
    phone: '0712345678',
    emailOtpHash: 'b'.repeat(64),
  })

  assert.equal(retry.kind, 'already_onboarded')
  assert.equal(retry.businessName, 'Google shop')
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO businesses')).length, 0)
  assert.equal(state.writes.filter(({ sql }) => sql.startsWith('INSERT INTO subscriptions')).length, 0)
  assert.equal(state.writes.filter(({ sql }) => /^UPDATE businesses\s+SET name = \?/.test(sql)).length, 1)
})

test('only an active Google owner placeholder is protected by the business API guard', async () => {
  const { database, state } = fakeGoogleDatabase({
    businesses: [placeholderBusiness],
  })
  const auth = createMariaDbAuth(database)
  assert.equal(await auth.requiresGoogleOnboarding({ user_id: 11, business_id: 42 }), true)
  assert.equal(await auth.requiresGoogleOnboarding({ user_id: 11, business_id: 0 }), false)
  assert.match(state.selected[0].sql, /member\.role = 'owner'/)
  assert.match(state.selected[0].sql, /user\.google_sub IS NOT NULL/)

  const pendingIdentity = fakeGoogleDatabase({
    businesses: [{ id: 42, name: 'Completed business', email_verified: 0 }],
  })
  const pendingAuth = createMariaDbAuth(pendingIdentity.database)
  assert.equal(await pendingAuth.requiresGoogleOnboarding({ user_id: 11, business_id: 42 }), true)
})

test('Google OTP cannot activate an account until an active business association exists', async () => {
  const pendingOtpUser = {
    ...pendingUser,
    email_otp_hash: 'a'.repeat(64),
    email_otp_current: 1,
    email_otp_attempts: 0,
  }
  const noBusiness = fakeGoogleDatabase({ emailOtpUsers: [pendingOtpUser] })
  const noBusinessAuth = createMariaDbAuth(noBusiness.database)
  assert.deepEqual(await noBusinessAuth.verifyEmail({
    email: pendingUser.email,
    codeHash: 'a'.repeat(64),
  }), { kind: 'onboarding_required' })
  assert.equal(noBusiness.state.writes.some(({ sql }) => sql.includes('email_verified = 1')), false)
  assert.equal(noBusiness.state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')), false)

  const completeMembership = {
    business_id: 42,
    role: 'owner',
    status: 'active',
    business_name: 'Google shop',
  }
  const verified = fakeGoogleDatabase({
    emailOtpUsers: [pendingOtpUser],
    memberships: [completeMembership],
    businesses: [{ id: 42, name: 'Google shop' }],
  })
  const verifiedAuth = createMariaDbAuth(verified.database, { createToken: () => 'verified-session' })
  const result = await verifiedAuth.verifyEmail({
    email: pendingUser.email,
    codeHash: 'a'.repeat(64),
  })
  assert.equal(result.kind, 'authenticated')
  assert.equal(result.token, 'verified-session')
  assert.ok(verified.state.writes.some(({ sql }) => sql.includes('email_verified = 1')))
  assert.ok(verified.state.writes.some(({ sql }) => sql.includes('INSERT INTO sessions')))
})

test('pending Google status is resolved from the signed-in user and preserves the resend cooldown', async () => {
  const { database } = fakeGoogleDatabase({
    userById: [{ ...pendingUser, otp_retry_after_seconds: 37 }],
    memberships: [{
      business_id: 42,
      role: 'owner',
      status: 'active',
      name: 'Google shop',
      phone: '0712345678',
    }],
    businesses: [{ id: 42, name: 'Google shop' }],
  })
  const auth = createMariaDbAuth(database)

  assert.deepEqual(await auth.getPendingGoogleRegistration(11), {
    kind: 'pending',
    step: 'verification',
    email: pendingUser.email,
    fullName: pendingUser.full_name,
    phone: '0712345678',
    businessName: 'Google shop',
    retryAfterSeconds: 37,
  })
})
