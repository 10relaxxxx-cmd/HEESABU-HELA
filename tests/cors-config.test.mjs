import assert from 'node:assert/strict'
import test from 'node:test'
import { getCorsOrigins, isCorsOriginAllowed } from '../server/cors-config.js'

test('development CORS defaults are limited to local frontend origins', () => {
  const origins = getCorsOrigins({ NODE_ENV: 'development' })
  assert.equal(isCorsOriginAllowed('http://localhost:5173', origins), true)
  assert.equal(isCorsOriginAllowed('http://localhost:4173', origins), true)
  assert.equal(isCorsOriginAllowed('https://untrusted.example', origins), false)
  assert.equal(isCorsOriginAllowed(undefined, origins), true)
})

test('production CORS requires exact HTTPS origins', () => {
  assert.throws(
    () => getCorsOrigins({ NODE_ENV: 'production' }),
    /CORS_ORIGINS must contain the approved HTTPS frontend origin/
  )

  const origins = getCorsOrigins({
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://kinyua.co.ke',
  })
  assert.equal(isCorsOriginAllowed('https://kinyua.co.ke', origins), true)
  assert.equal(isCorsOriginAllowed('https://other.example', origins), false)
})

test('CORS configuration rejects non-origin URLs and insecure production origins', () => {
  assert.throws(
    () => getCorsOrigins({ NODE_ENV: 'production', CORS_ORIGINS: 'http://kinyua.co.ke' }),
    /must use HTTPS/
  )
  assert.throws(
    () => getCorsOrigins({ NODE_ENV: 'production', CORS_ORIGINS: 'https://kinyua.co.ke/path' }),
    /without paths/
  )
  assert.throws(
    () => getCorsOrigins({ NODE_ENV: 'development', CORS_ORIGINS: 'not-an-origin' }),
    /valid origin URLs/
  )
})
