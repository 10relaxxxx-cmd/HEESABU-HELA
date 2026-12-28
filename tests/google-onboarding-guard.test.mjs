import assert from 'node:assert/strict'
import test from 'node:test'
import { createGoogleOnboardingGuard } from '../server/google-onboarding-guard.js'

async function runGuard({ method = 'GET', path = '/api/products', session = { user_id: 7, business_id: 12 }, onboarding = true } = {}) {
  let statusCode
  let body
  let nextCalled = false
  const guard = createGoogleOnboardingGuard({
    async requiresGoogleOnboarding() {
      return onboarding
    },
  })
  await guard(
    { method, path, session },
    {
      status(code) {
        statusCode = code
        return this
      },
      json(value) {
        body = value
        return this
      },
    },
    () => {
      nextCalled = true
    }
  )
  return { statusCode, body, nextCalled }
}

test('Google onboarding sessions cannot access business APIs until onboarding completes', async () => {
  const result = await runGuard()
  assert.equal(result.statusCode, 403)
  assert.equal(result.body.code, 'GOOGLE_REGISTRATION_INCOMPLETE')
  assert.equal(result.nextCalled, false)
})

test('Google onboarding permits only its completion endpoint and logout', async () => {
  for (const [method, path] of [
    ['POST', '/api/auth/google/onboarding'],
    ['POST', '/api/auth/logout'],
  ]) {
    const result = await runGuard({ method, path })
    assert.equal(result.nextCalled, true, `${method} ${path}`)
  }
  const bootstrap = await runGuard({ method: 'GET', path: '/api/bootstrap' })
  assert.equal(bootstrap.statusCode, 403)
  assert.equal(bootstrap.nextCalled, false)
})

test('completed Google onboarding continues to normal authenticated APIs', async () => {
  const result = await runGuard({ onboarding: false })
  assert.equal(result.nextCalled, true)
  assert.equal(result.statusCode, undefined)
})
