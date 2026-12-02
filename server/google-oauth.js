import crypto from 'node:crypto'

const CALLBACK_PATH = '/api/auth/google/callback'
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const leftBytes = Buffer.from(left)
  const rightBytes = Buffer.from(right)
  return leftBytes.length === rightBytes.length && crypto.timingSafeEqual(leftBytes, rightBytes)
}

function requiredValue(env, key) {
  const value = env[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${key} is required for Google authentication.`)
  }
  return value.trim()
}

export function getGoogleOAuthConfig(env = process.env, { required = false } = {}) {
  const keys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI']
  const configured = keys.filter((key) => typeof env[key] === 'string' && env[key].trim())
  if (!configured.length && !required) return null

  const clientId = requiredValue(env, 'GOOGLE_CLIENT_ID')
  const clientSecret = requiredValue(env, 'GOOGLE_CLIENT_SECRET')
  const redirectUri = requiredValue(env, 'GOOGLE_REDIRECT_URI')
  if (configured.length !== keys.length) {
    throw new Error('All GOOGLE_* authentication settings are required when Google auth is configured.')
  }

  let callback
  try {
    callback = new URL(redirectUri)
  } catch {
    throw new Error('GOOGLE_REDIRECT_URI must be an absolute callback URL.')
  }
  const localHttp = env.NODE_ENV !== 'production'
    && callback.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname)
  if ((!localHttp && callback.protocol !== 'https:')
    || callback.pathname !== CALLBACK_PATH
    || callback.search
    || callback.hash
    || callback.username
    || callback.password) {
    throw new Error(`GOOGLE_REDIRECT_URI must be HTTPS and end with ${CALLBACK_PATH}.`)
  }

  return Object.freeze({ clientId, clientSecret, redirectUri })
}

export function validateGoogleIdentity(payload, { clientId, nonceHash, now = Date.now() }) {
  if (!payload || typeof payload !== 'object') return null
  if (!['https://accounts.google.com', 'accounts.google.com'].includes(payload.iss)) return null
  if (payload.aud !== clientId || (payload.azp && payload.azp !== clientId)) return null
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null
  if (payload.email_verified !== true) return null
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255) return null
  if (typeof payload.email !== 'string' || !EMAIL_PATTERN.test(payload.email)) return null
  if (typeof payload.nonce !== 'string' || !constantTimeEqual(hash(payload.nonce), nonceHash)) return null

  const email = payload.email.trim().toLowerCase()
  const name = typeof payload.name === 'string' ? payload.name.trim().slice(0, 191) : ''
  return { googleSub: payload.sub, email, fullName: name || email.split('@')[0] }
}

export function createGoogleOAuthService({
  auth,
  client,
  config,
  now = () => Date.now(),
  randomBytes = crypto.randomBytes,
} = {}) {
  if (!auth || !client || !config?.clientId || !config.redirectUri) {
    throw new TypeError('Google OAuth service requires auth, client, and validated configuration.')
  }

  return Object.freeze({
    async start({ intent, userId = null, sessionId = null, registration = null, frontendOrigin }) {
      if (!['login', 'register', 'link'].includes(intent)) {
        throw new TypeError('Invalid Google OAuth intent.')
      }
      if (typeof frontendOrigin !== 'string' || !frontendOrigin) {
        throw new TypeError('Google OAuth requires an approved frontend origin.')
      }
      if ((intent === 'link') !== (userId !== null)) {
        throw new TypeError('Google account linking requires an authenticated user.')
      }
      const validSessionId = (typeof sessionId === 'number'
        && Number.isSafeInteger(sessionId) && sessionId > 0)
        || (typeof sessionId === 'string' && /^\d+$/.test(sessionId))
      if ((intent === 'link') !== validSessionId) {
        throw new TypeError('Google account linking requires an active session.')
      }
      if (intent === 'register' && (!registration?.businessName || !registration?.ownerName)) {
        throw new TypeError('Google registration requires business and owner details.')
      }

      const state = randomBytes(32).toString('base64url')
      const nonce = randomBytes(32).toString('base64url')
      const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync()
      if (!codeVerifier || !codeChallenge) throw new Error('Google PKCE verifier generation failed.')

      await auth.createGoogleOAuthState({
        stateHash: hash(state),
        nonceHash: hash(nonce),
        codeVerifier,
        intent,
        userId,
        sessionId,
        registration,
        frontendOrigin,
      })

      const authorizationUrl = client.generateAuthUrl({
        access_type: 'online',
        scope: ['openid', 'email', 'profile'],
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: codeChallenge,
        prompt: 'select_account',
      })
      return { state, authorizationUrl }
    },

    async complete({ state, cookieState, code, providerError }) {
      if (!constantTimeEqual(state, cookieState)) return { kind: 'invalid_state' }

      const oauthState = await auth.consumeGoogleOAuthState(hash(state))
      if (!oauthState) return { kind: 'expired_state' }

      const intent = oauthState.intent
      const flow = { intent, frontendOrigin: oauthState.frontend_origin }
      if (providerError) {
        return { kind: providerError === 'access_denied' ? 'cancelled' : 'authorization_failed', ...flow }
      }
      if (typeof code !== 'string' || !code) return { kind: 'authorization_failed', ...flow }

      let identity
      try {
        const { tokens } = await client.getToken({
          code,
          codeVerifier: oauthState.code_verifier,
          redirect_uri: config.redirectUri,
        })
        if (typeof tokens.id_token !== 'string' || !tokens.id_token) {
          return { kind: 'verification_failed', ...flow }
        }
        const ticket = await client.verifyIdToken({
          idToken: tokens.id_token,
          audience: config.clientId,
        })
        identity = validateGoogleIdentity(ticket.getPayload(), {
          clientId: config.clientId,
          nonceHash: oauthState.nonce_hash,
          now: now(),
        })
      } catch {
        return { kind: 'verification_failed', ...flow }
      }
      if (!identity) return { kind: 'verification_failed', ...flow }

      if (intent === 'link') {
        return {
          ...await auth.linkGoogleIdentity({
            userId: oauthState.user_id,
            sessionId: oauthState.session_id,
            googleSub: identity.googleSub,
            email: identity.email,
          }),
          ...flow,
        }
      }

      return {
        ...await auth.authenticateGoogle({
          ...identity,
          intent,
          registration: intent === 'register'
            ? {
              businessName: oauthState.business_name,
              ownerName: oauthState.owner_name,
              phone: oauthState.phone,
              businessType: oauthState.business_type,
              location: oauthState.location,
            }
            : null,
        }),
        ...flow,
      }
    },
  })
}
