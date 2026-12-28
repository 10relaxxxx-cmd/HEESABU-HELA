import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { createGoogleOAuthService, getGoogleOAuthConfig } from '../server/google-oauth.js'
import { googleCallbackRedirect } from '../server/google-redirect.js'

const fixedNow = Date.parse('2026-01-02T03:04:05.000Z')
const config = {
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  redirectUri: 'https://api.example.test/api/auth/google/callback',
}

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function validPayload(nonce, overrides = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: config.clientId,
    exp: fixedNow / 1000 + 300,
    email_verified: true,
    sub: 'google-sub-123',
    email: 'Owner@Example.test',
    name: 'Google Owner',
    nonce,
    ...overrides,
  }
}

function createFlow({
  payload,
  stateExists = true,
  verifyFailure = false,
  authResult = { kind: 'authenticated', token: 'test-session-token' },
} = {}) {
  let authOptions
  let tokenOptions
  let verificationOptions
  let persistedState
  let authenticateInput
  let linkInput
  let consumed = 0
  let verifiedPayload = payload
  const auth = {
    async createGoogleOAuthState(input) {
      persistedState = input
    },
    async consumeGoogleOAuthState(stateHash) {
      consumed++
      if (!stateExists || stateHash !== persistedState.stateHash) return null
      const registration = persistedState.registration ?? {}
      return {
        state_hash: persistedState.stateHash,
        nonce_hash: persistedState.nonceHash,
        code_verifier: persistedState.codeVerifier,
        intent: persistedState.intent,
        user_id: persistedState.userId,
        session_id: persistedState.sessionId,
        frontend_origin: 'https://kinyua.co.ke',
        business_name: registration.businessName ?? null,
        owner_name: registration.ownerName ?? null,
        phone: registration.phone ?? null,
        business_type: registration.businessType ?? null,
        location: registration.location ?? null,
      }
    },
    async authenticateGoogle(input) {
      authenticateInput = input
      return authResult
    },
    async linkGoogleIdentity(input) {
      linkInput = input
      return { kind: 'linked' }
    },
  }
  const client = {
    async generateCodeVerifierAsync() {
      return { codeVerifier: 'test-pkce-verifier', codeChallenge: 'test-pkce-challenge' }
    },
    generateAuthUrl(options) {
      authOptions = options
      return `https://accounts.google.com/o/oauth2/v2/auth?state=${options.state}`
    },
    async getToken(options) {
      tokenOptions = options
      return { tokens: { id_token: 'mock-signed-id-token' } }
    },
    async verifyIdToken(options) {
      verificationOptions = options
      if (verifyFailure) throw new Error('mock token verification failure')
      return { getPayload: () => verifiedPayload ?? validPayload(authOptions.nonce) }
    },
  }
  const service = createGoogleOAuthService({
    auth,
    client,
    config,
    now: () => fixedNow,
  })

  return {
    auth,
    service,
    get authOptions() { return authOptions },
    get tokenOptions() { return tokenOptions },
    get verificationOptions() { return verificationOptions },
    get persistedState() { return persistedState },
    get authenticateInput() { return authenticateInput },
    get linkInput() { return linkInput },
    get consumed() { return consumed },
    setPayload(value) { verifiedPayload = value },
  }
}

test('Google OAuth config requires credentials and an HTTPS callback URL', () => {
  assert.equal(getGoogleOAuthConfig({}), null)
  assert.throws(() => getGoogleOAuthConfig({ GOOGLE_CLIENT_ID: 'test-id' }), /GOOGLE_CLIENT_SECRET/)
  assert.deepEqual(getGoogleOAuthConfig({
    NODE_ENV: 'production',
    GOOGLE_CLIENT_ID: config.clientId,
    GOOGLE_CLIENT_SECRET: config.clientSecret,
    GOOGLE_REDIRECT_URI: config.redirectUri,
  }), config)
  assert.throws(() => getGoogleOAuthConfig({
    NODE_ENV: 'production',
    GOOGLE_CLIENT_ID: config.clientId,
    GOOGLE_CLIENT_SECRET: config.clientSecret,
    GOOGLE_REDIRECT_URI: 'http://api.example.test/api/auth/google/callback',
  }), /must be HTTPS/)
  assert.throws(() => getGoogleOAuthConfig({
    NODE_ENV: 'production',
    GOOGLE_CLIENT_ID: config.clientId,
    GOOGLE_CLIENT_SECRET: config.clientSecret,
    GOOGLE_REDIRECT_URI: 'https://api.example.test/other',
  }), /must be HTTPS and end with/)
})

test('Google OAuth start persists state and nonce hashes and requests PKCE S256', async () => {
  const flow = createFlow()
  const result = await flow.service.start({
    intent: 'register',
    frontendOrigin: 'https://kinyua.co.ke',
    registration: {
      businessName: 'Google shop',
      ownerName: 'Google Owner',
    },
  })

  assert.equal(result.state.length, 43)
  assert.equal(flow.persistedState.stateHash, hash(result.state))
  assert.match(flow.persistedState.nonceHash, /^[a-f0-9]{64}$/)
  assert.equal(flow.persistedState.codeVerifier, 'test-pkce-verifier')
  assert.equal(flow.persistedState.frontendOrigin, 'https://kinyua.co.ke')
  assert.deepEqual(flow.authOptions.scope, ['openid', 'email', 'profile'])
  assert.equal(flow.authOptions.code_challenge_method, 'S256')
  assert.equal(flow.authOptions.code_challenge, 'test-pkce-challenge')
  assert.equal(flow.authOptions.state, result.state)
  assert.ok(flow.authOptions.nonce)
})

test('Google registration start accepts an intent with no business details', async () => {
  const flow = createFlow()
  const result = await flow.service.start({
    intent: 'register',
    frontendOrigin: 'https://kinyua.co.ke',
  })

  assert.equal(result.state.length, 43)
  assert.equal(flow.persistedState.intent, 'register')
  assert.equal(flow.persistedState.registration, null)
})

test('Google signup callback completes without business details for onboarding', async () => {
  const flow = createFlow({
    authResult: { kind: 'pending_registration', userId: 17, step: 'onboarding' },
  })
  const started = await flow.service.start({
    intent: 'register',
    frontendOrigin: 'https://kinyua.co.ke',
  })

  const result = await flow.service.complete({
    state: started.state,
    cookieState: started.state,
    code: 'mock-authorization-code',
  })

  assert.equal(result.kind, 'pending_registration')
  assert.equal(flow.authenticateInput.intent, 'register')
  assert.deepEqual(flow.authenticateInput.registration, {
    businessName: null,
    ownerName: null,
    phone: null,
    businessType: null,
    location: null,
  })
  assert.equal(
    googleCallbackRedirect(result, new Set(['https://kinyua.co.ke'])),
    'https://kinyua.co.ke/business-onboarding?google=pending'
  )
})

test('Google callback directs pending verification to OTP and failures away from the homepage', () => {
  const origins = new Set(['https://kinyua.co.ke'])
  assert.equal(
    googleCallbackRedirect({
      kind: 'pending_registration',
      step: 'verification',
      frontendOrigin: 'https://kinyua.co.ke',
    }, origins),
    'https://kinyua.co.ke/google-email-verification?google=pending'
  )
  assert.equal(
    googleCallbackRedirect({ kind: 'failed', intent: 'register' }, origins),
    'https://kinyua.co.ke/signup?google=failed'
  )
  assert.equal(
    googleCallbackRedirect({ kind: 'failed' }, new Set()),
    '/signin?google=failed'
  )
})

test('Google callback exchanges the code with PKCE and authenticates verified Google claims', async () => {
  const flow = createFlow()
  const started = await flow.service.start({
    intent: 'register',
    frontendOrigin: 'https://kinyua.co.ke',
    registration: {
      businessName: 'Google shop',
      ownerName: 'Google Owner',
      phone: '0712345678',
      businessType: 'retail_shop',
      location: 'Nairobi',
    },
  })

  const result = await flow.service.complete({
    state: started.state,
    cookieState: started.state,
    code: 'mock-authorization-code',
  })

  assert.equal(result.kind, 'authenticated')
  assert.equal(result.intent, 'register')
  assert.equal(result.frontendOrigin, 'https://kinyua.co.ke')
  assert.deepEqual(flow.tokenOptions, {
    code: 'mock-authorization-code',
    codeVerifier: 'test-pkce-verifier',
    redirect_uri: config.redirectUri,
  })
  assert.deepEqual(flow.verificationOptions, {
    idToken: 'mock-signed-id-token',
    audience: config.clientId,
  })
  assert.deepEqual(flow.authenticateInput, {
    googleSub: 'google-sub-123',
    email: 'owner@example.test',
    fullName: 'Google Owner',
    intent: 'register',
    registration: {
      businessName: 'Google shop',
      ownerName: 'Google Owner',
      phone: '0712345678',
      businessType: 'retail_shop',
      location: 'Nairobi',
    },
  })
})

test('Google callback rejects invalid claims before account lookup or session creation', async (t) => {
  const cases = [
    ['expired ID token', { exp: fixedNow / 1000 - 1 }],
    ['incorrect audience', { aud: 'other-client-id' }],
    ['incorrect issuer', { iss: 'https://attacker.example.test' }],
    ['unverified email', { email_verified: false }],
    ['incorrect nonce', { nonce: 'attacker-nonce' }],
  ]

  for (const [label, overrides] of cases) {
    await t.test(label, async () => {
      const flow = createFlow()
      const started = await flow.service.start({
        intent: 'register',
        frontendOrigin: 'https://kinyua.co.ke',
      })
      flow.setPayload(validPayload(flow.authOptions.nonce, overrides))
      const result = await flow.service.complete({
        state: started.state,
        cookieState: started.state,
        code: 'mock-authorization-code',
      })
      assert.equal(result.kind, 'verification_failed')
      assert.equal(flow.authenticateInput, undefined)
    })
  }
})

test('Google callback rejects invalid ID-token signatures and expired OAuth state', async () => {
  const signatureFailure = createFlow({ verifyFailure: true })
  const started = await signatureFailure.service.start({
    intent: 'login',
    frontendOrigin: 'https://kinyua.co.ke',
  })
  assert.equal((await signatureFailure.service.complete({
    state: started.state,
    cookieState: started.state,
    code: 'mock-authorization-code',
  })).kind, 'verification_failed')
  assert.equal(signatureFailure.authenticateInput, undefined)

  const expiredState = createFlow({ stateExists: false })
  const expiredStart = await expiredState.service.start({
    intent: 'login',
    frontendOrigin: 'https://kinyua.co.ke',
  })
  assert.equal((await expiredState.service.complete({
    state: expiredStart.state,
    cookieState: expiredStart.state,
    code: 'mock-authorization-code',
  })).kind, 'expired_state')
  assert.equal(expiredState.tokenOptions, undefined)
})

test('Google callback enforces browser state and handles cancelled consent safely', async () => {
  const mismatch = createFlow()
  const first = await mismatch.service.start({ intent: 'login', frontendOrigin: 'https://kinyua.co.ke' })
  assert.equal((await mismatch.service.complete({
    state: first.state,
    cookieState: 'different-state',
    code: 'mock-authorization-code',
  })).kind, 'invalid_state')
  assert.equal(mismatch.consumed, 0)

  const cancelled = createFlow()
  const second = await cancelled.service.start({ intent: 'login', frontendOrigin: 'https://kinyua.co.ke' })
  const result = await cancelled.service.complete({
    state: second.state,
    cookieState: second.state,
    providerError: 'access_denied',
  })
  assert.equal(result.kind, 'cancelled')
  assert.equal(cancelled.tokenOptions, undefined)
})

test('Google account linking uses the session-bound user id and verified provider identity', async () => {
  const flow = createFlow()
  const started = await flow.service.start({
    intent: 'link',
    userId: 11,
    sessionId: 20,
    frontendOrigin: 'https://kinyua.co.ke',
  })
  const result = await flow.service.complete({
    state: started.state,
    cookieState: started.state,
    code: 'mock-authorization-code',
  })

  assert.equal(result.kind, 'linked')
  assert.deepEqual(flow.linkInput, {
    userId: 11,
    sessionId: 20,
    googleSub: 'google-sub-123',
    email: 'owner@example.test',
  })
  assert.equal(flow.authenticateInput, undefined)
})
