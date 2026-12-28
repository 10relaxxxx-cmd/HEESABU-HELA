import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOtpEmail, createSmtpMailer, getSmtpConfig } from '../server/email-smtp.js'

function smtpEnv(overrides = {}) {
  return {
    SMTP_HOST: 'mail.kinyua.co.ke',
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: 'biz@kinyua.co.ke',
    SMTP_PASS: 'test-only-password',
    SMTP_FROM: 'biz@kinyua.co.ke',
    ...overrides,
  }
}

test('SMTP config requires complete authenticated implicit TLS settings on port 465', () => {
  const config = getSmtpConfig(smtpEnv(), { required: true })
  assert.equal(config.host, 'mail.kinyua.co.ke')
  assert.equal(config.port, 465)
  assert.equal(config.secure, true)
  assert.equal(config.user, 'biz@kinyua.co.ke')
  assert.equal(config.from, 'biz@kinyua.co.ke')

  assert.throws(() => getSmtpConfig(smtpEnv({ SMTP_PASS: '' }), { required: true }), /SMTP_PASS is required/)
  assert.throws(() => getSmtpConfig(smtpEnv({ SMTP_SECURE: 'false' }), { required: true }), /implicit TLS/)
  assert.throws(() => getSmtpConfig(smtpEnv({ SMTP_PORT: 'not-a-port' }), { required: true }), /SMTP_PORT/)
})

test('OTP email is branded, includes expiry, and accepts only six-digit codes', () => {
  const message = createOtpEmail('004271')
  assert.equal(message.subject, 'Your HESABU HELA verification code')
  assert.match(message.text, /HESABU HELA/)
  assert.match(message.text, /004271/)
  assert.match(message.text, /expires in 10 minutes/)
  assert.match(message.text, /Never share this code/)
  assert.match(message.html, /HESABU HELA/)
  assert.match(message.html, /expires in <strong>10 minutes<\/strong>/)
  assert.match(message.html, /Never share this code/)
  assert.throws(() => createOtpEmail('4271'), /six digits/)
})

test('SMTP mailer uses authenticated secure transport and sends OTP content', async () => {
  let transportOptions
  let mailOptions
  let closeCount = 0
  const mailer = createSmtpMailer({
    env: smtpEnv(),
    createTransport(options) {
      transportOptions = options
      return {
        async sendMail(message) {
          mailOptions = message
        },
        close() {
          closeCount++
        },
      }
    },
  })

  assert.equal(mailer.configured, true)
  assert.deepEqual(transportOptions, {
    host: 'mail.kinyua.co.ke',
    port: 465,
    secure: true,
    auth: { user: 'biz@kinyua.co.ke', pass: 'test-only-password' },
    tls: { rejectUnauthorized: true },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
  })
  const sent = await mailer.send({
    to: 'owner@example.test',
    ...createOtpEmail('004271'),
  })
  assert.equal(sent, 'sent')
  assert.deepEqual(mailOptions.from, {
    name: 'HESABU HELA',
    address: 'biz@kinyua.co.ke',
  })
  assert.equal(mailOptions.to, 'owner@example.test')
  assert.match(mailOptions.text, /004271/)
  assert.match(mailOptions.html, /HESABU HELA/)
  mailer.close()
  assert.equal(closeCount, 1)
})

test('SMTP authentication, connection, and timeout failures are sanitized', async (t) => {
  for (const code of ['EAUTH', 'ECONNECTION', 'ETIMEDOUT']) {
    await t.test(code, async () => {
      const logged = []
      const mailer = createSmtpMailer({
        env: smtpEnv(),
        createTransport() {
          return {
            async sendMail() {
              const error = new Error('test-only-password OTP 004271 owner@example.test')
              error.code = code
              throw error
            },
            close() {},
          }
        },
        logger: { error(message) { logged.push(message) } },
      })

      assert.equal(await mailer.send({
        to: 'owner@example.test',
        ...createOtpEmail('004271'),
      }), 'failed')
      assert.equal(logged.length, 1)
      assert.match(logged[0], new RegExp(code))
      assert.doesNotMatch(logged[0], /test-only-password|004271|owner@example\.test/)
    })
  }
})

test('SMTP delivery is explicitly unavailable when no SMTP settings are configured', async () => {
  let transportCreated = false
  const mailer = createSmtpMailer({
    env: {},
    createTransport() {
      transportCreated = true
      throw new Error('Must not create a transport.')
    },
  })

  assert.equal(mailer.configured, false)
  assert.equal(await mailer.send({ to: 'owner@example.test', subject: 'Test' }), 'not_configured')
  assert.equal(transportCreated, false)
})
