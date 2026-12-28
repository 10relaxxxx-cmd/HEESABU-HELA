import { createOtpEmail } from './email-smtp.js'

export const EMAIL_OTP_RESEND_SECONDS = 60

export async function sendRegistrationOtp({ email, code, emailDelivery }) {
  const delivery = await emailDelivery.send({
    to: email,
    ...createOtpEmail(code),
  })

  if (delivery === 'sent') {
    return {
      status: 201,
      body: { requiresEmailVerification: true, email },
    }
  }

  return {
    status: 503,
    body: {
      code: 'EMAIL_OTP_DELIVERY_FAILED',
      error: 'Your account is pending email verification, but the code could not be delivered. Request another code in one minute.',
      requiresEmailVerification: true,
      email,
      retryAfterSeconds: EMAIL_OTP_RESEND_SECONDS,
    },
  }
}

export async function sendResentOtp({ email, code, emailDelivery }) {
  const delivery = await emailDelivery.send({
    to: email,
    ...createOtpEmail(code),
  })

  if (delivery === 'sent') {
    return { status: 200, body: { message: 'A new verification code has been sent.' } }
  }

  return {
    status: 503,
    body: {
      code: 'EMAIL_OTP_DELIVERY_FAILED',
      error: 'The verification code could not be delivered. Wait one minute before trying again.',
      retryAfterSeconds: EMAIL_OTP_RESEND_SECONDS,
    },
  }
}
