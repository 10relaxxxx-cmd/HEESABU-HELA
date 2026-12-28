import assert from 'node:assert/strict'
import test from 'node:test'
import { sendRegistrationOtp, sendResentOtp } from '../server/registration-otp.js'

test('registration OTP delivery returns a verification-required response only after email was sent', async () => {
  const sentMessages = []
  const result = await sendRegistrationOtp({
    email: 'owner@example.test',
    code: '004271',
    emailDelivery: {
      async send(message) {
        sentMessages.push(message)
        return 'sent'
      },
    },
  })

  assert.equal(result.status, 201)
  assert.deepEqual(result.body, {
    requiresEmailVerification: true,
    email: 'owner@example.test',
  })
  assert.equal(sentMessages.length, 1)
  assert.equal(sentMessages[0].to, 'owner@example.test')
  assert.match(sentMessages[0].text, /004271/)
})

test('failed registration OTP delivery stays pending and never returns authentication data', async () => {
  const result = await sendRegistrationOtp({
    email: 'owner@example.test',
    code: '004271',
    emailDelivery: { async send() { return 'failed' } },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.code, 'EMAIL_OTP_DELIVERY_FAILED')
  assert.equal(result.body.requiresEmailVerification, true)
  assert.equal(result.body.email, 'owner@example.test')
  assert.equal(result.body.retryAfterSeconds, 60)
  assert.match(result.body.error, /pending email verification/i)
  assert.equal('token' in result.body, false)
  assert.equal('business' in result.body, false)
})

test('unconfigured SMTP does not report registration email as sent', async () => {
  const result = await sendRegistrationOtp({
    email: 'owner@example.test',
    code: '004271',
    emailDelivery: { async send() { return 'not_configured' } },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.code, 'EMAIL_OTP_DELIVERY_FAILED')
})

test('resend OTP email failures are explicit and tell the client when to retry', async () => {
  const result = await sendResentOtp({
    email: 'owner@example.test',
    code: '004271',
    emailDelivery: { async send() { return 'failed' } },
  })

  assert.equal(result.status, 503)
  assert.equal(result.body.code, 'EMAIL_OTP_DELIVERY_FAILED')
  assert.equal(result.body.retryAfterSeconds, 60)
})

