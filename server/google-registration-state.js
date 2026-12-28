import crypto from 'node:crypto'

export const GOOGLE_REGISTRATION_STATE_TTL_MS = 24 * 60 * 60 * 1000

function signingKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new TypeError('Google registration state requires the configured OTP secret.')
  }
  return crypto.createHmac('sha256', secret)
    .update('hesabuhela-google-registration-state-v1')
    .digest()
}

function signature(payload, secret) {
  return crypto.createHmac('sha256', signingKey(secret)).update(payload).digest('base64url')
}

export function createGoogleRegistrationState({
  userId,
  secret,
  now = Date.now(),
  randomBytes = crypto.randomBytes,
}) {
  if (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1) {
    throw new TypeError('Google registration state requires a valid user ID.')
  }
  const payload = Buffer.from(JSON.stringify({
    userId: Number(userId),
    expiresAt: now + GOOGLE_REGISTRATION_STATE_TTL_MS,
    nonce: randomBytes(32).toString('base64url'),
  })).toString('base64url')
  return `${payload}.${signature(payload, secret)}`
}

export function readGoogleRegistrationState(value, { secret, now = Date.now() }) {
  if (typeof value !== 'string' || value.length > 1024) return null
  const [payload, suppliedSignature, extra] = value.split('.')
  if (!payload || !suppliedSignature || extra !== undefined) return null

  const expected = Buffer.from(signature(payload, secret))
  const actual = Buffer.from(suppliedSignature)
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null

  let state
  try {
    state = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!Number.isSafeInteger(state.userId) || state.userId < 1
    || !Number.isSafeInteger(state.expiresAt) || state.expiresAt <= now
    || typeof state.nonce !== 'string' || state.nonce.length < 32) return null
  return { userId: state.userId }
}
