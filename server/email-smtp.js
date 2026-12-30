import { providerFetch } from './provider-https.js'
import nodemailer from 'nodemailer'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SMTP_TIMEOUT_MS = 10000
export const EMAIL_OTP_VALIDITY_MINUTES = 10

function requiredValue(env, key) {
  const value = env[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${key} is required for SMTP email delivery.`)
  }
  return value.trim()
}

export function getSmtpConfig(env = process.env, { required = false } = {}) {
  const keys = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM']
  const configured = keys.filter((key) => typeof env[key] === 'string' && env[key].trim() !== '')
  if (configured.length === 0 && !required) return null

  const host = requiredValue(env, 'SMTP_HOST')
  const portValue = requiredValue(env, 'SMTP_PORT')
  if (!/^\d+$/.test(portValue)) throw new Error('SMTP_PORT must be an integer between 1 and 65535.')
  const port = Number(portValue)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.')
  }
  const secureValue = requiredValue(env, 'SMTP_SECURE').toLowerCase()
  if (!['true', 'false'].includes(secureValue)) {
    throw new Error('SMTP_SECURE must be "true" or "false".')
  }
  const secure = secureValue === 'true'
  if (port === 465 && !secure) {
    throw new Error('SMTP_SECURE must be true when using implicit TLS on port 465.')
  }
  const user = requiredValue(env, 'SMTP_USER')
  const pass = env.SMTP_PASS
  if (typeof pass !== 'string' || pass.trim() === '') {
    throw new Error('SMTP_PASS is required for SMTP email delivery.')
  }
  const from = requiredValue(env, 'SMTP_FROM')
  const isResend = host.toLowerCase() === 'smtp.resend.com'
  if (isResend && (user !== 'resend' || port !== 465 || !secure)) {
    throw new Error('Resend SMTP requires username resend and implicit TLS on port 465.')
  }
  if ((!isResend && !EMAIL_PATTERN.test(user)) || !EMAIL_PATTERN.test(from)) {
    throw new Error('SMTP_USER and SMTP_FROM must be valid email addresses unless SMTP_USER is resend for Resend.')
  }
  if (configured.length !== keys.length) {
    throw new Error('All SMTP_* environment variables are required when SMTP is configured.')
  }

  return { host, port, secure, user, pass, from }
}

function safeErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code.toUpperCase() : ''
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : 'UNKNOWN'
}

export function createOtpEmail(code) {
  if (!/^\d{6}$/.test(code)) throw new TypeError('Email verification code must contain six digits.')
  const subject = 'Your HELATRAK verification code'
  const expiry = `${EMAIL_OTP_VALIDITY_MINUTES} minutes`
  const text = [
    'HELATRAK',
    '',
    'Use this code to verify your HELATRAK email address:',
    code,
    '',
    `This code expires in ${expiry}. Never share this code with anyone, including HELATRAK support.`,
    'If you did not request it, you can ignore this email.',
  ].join('\n')
  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;background:#f1f5f9;font-family:Arial,sans-serif;color:#0f172a">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 12px">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fff;border-radius:16px;overflow:hidden">
          <tr><td style="background:#047857;padding:24px 32px;color:#fff;font-size:20px;font-weight:700">HELATRAK</td></tr>
          <tr><td style="padding:32px">
            <h1 style="margin:0 0 12px;font-size:22px">Verify your email</h1>
            <p style="margin:0 0 24px;color:#475569;line-height:1.6">Enter this one-time code to finish setting up your account.</p>
            <div style="padding:18px;text-align:center;background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;color:#065f46;font-size:32px;font-weight:700;letter-spacing:8px">${code}</div>
            <p style="margin:24px 0 0;color:#475569;line-height:1.6">This code expires in <strong>${expiry}</strong>. Never share this code with anyone, including HELATRAK support.</p>
            <p style="margin:12px 0 0;color:#475569;line-height:1.6">If you did not request it, you can safely ignore this email.</p>
          </td></tr>
          <tr><td style="padding:16px 32px;background:#f8fafc;color:#64748b;font-size:12px">HELATRAK · Secure business management</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`
  return { subject, text, html }
}

export function createSmtpMailer({
  env = process.env,
  createTransport = nodemailer.createTransport,
  logger = console,
  fetchImpl = providerFetch,
} = {}) {
  const config = getSmtpConfig(env)
  if (!config) {
    return Object.freeze({
      configured: false,
      async send() {
        return 'not_configured'
      },
      close() {},
    })
  }

  const mode = env.EMAIL_TRANSPORT?.trim() || 'smtp'
  if (!['smtp', 'resend-api'].includes(mode)) throw new Error('Unsupported EMAIL_TRANSPORT.')
  if (mode === 'resend-api') {
    if (config.host.toLowerCase() !== 'smtp.resend.com' || config.user !== 'resend') {
      throw new Error('Resend HTTPS delivery requires the existing Resend SMTP credentials.')
    }
    return Object.freeze({
      configured: true,
      async send({ to, replyTo, subject, text, html }) {
        if (typeof to !== 'string' || !EMAIL_PATTERN.test(to)) return 'not_configured'
        try {
          const response = await fetchImpl('https://api.resend.com/emails', {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: `Bearer ${config.pass}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              from: `HELATRAK <${config.from}>`,
              to: [to],
              ...(replyTo ? { reply_to: replyTo } : {}),
              subject,
              text,
              ...(html ? { html } : {}),
            }),
            signal: AbortSignal.timeout(SMTP_TIMEOUT_MS),
          })
          if (!response.ok) {
            logger.error(`Resend HTTPS email delivery failed (HTTP ${Number(response.status) || 0}).`)
            return 'failed'
          }
          const result = await response.json()
          if (typeof result?.id !== 'string' || !result.id) {
            logger.error('Resend HTTPS email delivery failed (INVALID_RESPONSE).')
            return 'failed'
          }
          return 'sent'
        } catch (error) {
          logger.error(`Resend HTTPS email delivery failed (${safeErrorCode(error)}).`)
          return 'failed'
        }
      },
      close() {},
    })
  }

  const transporter = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    tls: { rejectUnauthorized: true },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  })

  return Object.freeze({
    configured: true,
    async send({ to, replyTo, subject, text, html }) {
      if (typeof to !== 'string' || !EMAIL_PATTERN.test(to)) return 'not_configured'
      try {
        await transporter.sendMail({
          from: { name: 'HELATRAK', address: config.from },
          to,
          ...(replyTo ? { replyTo } : {}),
          subject,
          text,
          ...(html ? { html } : {}),
        })
        return 'sent'
      } catch (error) {
        logger.error(`SMTP email delivery failed (${safeErrorCode(error)}).`)
        return 'failed'
      }
    },
    close() {
      transporter.close()
    },
  })
}
