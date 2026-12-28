import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGoogleRegistrationState,
  GOOGLE_REGISTRATION_STATE_TTL_MS,
  readGoogleRegistrationState,
} from '../server/google-registration-state.js'

const secret = 'a-secure-test-secret-that-is-long-enough'

test('Google pending-registration state is signed, expires, and reveals only the user id', () => {
  const token = createGoogleRegistrationState({
    userId: 23,
    secret,
    now: 1000,
    randomBytes: (length) => Buffer.alloc(length, 7),
  })

  assert.deepEqual(readGoogleRegistrationState(token, { secret, now: 1000 }), { userId: 23 })
  assert.equal(readGoogleRegistrationState(token, {
    secret,
    now: 1000 + GOOGLE_REGISTRATION_STATE_TTL_MS,
  }), null)
  assert.equal(readGoogleRegistrationState(token, { secret: `${secret}-other`, now: 1000 }), null)
  assert.equal(readGoogleRegistrationState(`${token}x`, { secret, now: 1000 }), null)
})

test('Google pending-registration state rejects invalid user IDs and weak signing secrets', () => {
  assert.throws(() => createGoogleRegistrationState({ userId: 0, secret }), /valid user ID/)
  assert.throws(() => createGoogleRegistrationState({ userId: 23, secret: 'weak' }), /OTP secret/)
  const token = createGoogleRegistrationState({ userId: 23, secret })
  assert.throws(() => readGoogleRegistrationState(token, { secret: 'weak' }), /OTP secret/)
})
