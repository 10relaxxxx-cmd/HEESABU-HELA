import crypto from 'node:crypto'
import { EMAIL_OTP_VALIDITY_MINUTES } from '../email-smtp.js'
import { TRIAL_DURATION_MS } from '../subscription-policy.js'

export const GOOGLE_ONBOARDING_BUSINESS_NAME = 'Google Business (Onboarding)'

const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000
const EMAIL_OTP_DURATION_MS = EMAIL_OTP_VALIDITY_MINUTES * 60 * 1000
const EMAIL_OTP_MAX_ATTEMPTS = 5
const GOOGLE_OAUTH_STATE_DURATION_MS = 10 * 60 * 1000

function databaseTimestamp(date) {
  return date.toISOString().slice(0, 23).replace('T', ' ')
}

function sessionToken() {
  return crypto.randomBytes(32).toString('hex')
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function accountConflict() {
  return Object.assign(new Error('An account with this email already exists. Sign in instead.'), {
    code: 'EMAIL_ALREADY_REGISTERED',
  })
}

function assertSafeBusinessId(value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error('MariaDB returned an invalid business identifier.')
  }
  return value
}

function validKenyanPhone(value) {
  return /^(\+?254|0)[17]\d{8}$/.test(value)
}

function createdId(result, entity) {
  if (!Number.isSafeInteger(result.insertId) || result.insertId < 1) {
    throw new Error(`MariaDB returned an invalid ${entity} identifier.`)
  }
  return result.insertId
}

export function createMariaDbAuth(database, { now = () => new Date(), createToken = sessionToken } = {}) {
  async function insertSession(tx, userId, businessId) {
    const token = createToken()
    const createdAt = now()
    const expiresAt = new Date(createdAt.getTime() + SESSION_DURATION_MS)
    await tx.execute(
      'INSERT INTO sessions (token_hash, user_id, business_id, expires_at) VALUES (?, ?, ?, ?)',
      [tokenHash(token), userId, businessId, databaseTimestamp(expiresAt)]
    )
    return token
  }

  async function writeAudit(tx, businessId, action, entityType, entityId, details) {
    await tx.execute(
      'INSERT INTO audit_logs (business_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)',
      [businessId, action, entityType, entityId, JSON.stringify(details)]
    )
  }

  async function createOwnerBusiness(tx, {
    userId,
    email,
    businessName,
    ownerName,
    phone,
    businessType,
    location,
    plan,
    startedAt,
    trialEndsAt,
    auditAction,
  }) {
    const businessResult = await tx.execute(
      'INSERT INTO businesses (name, business_type, phone, email, location) VALUES (?, ?, ?, ?, ?)',
      [businessName, businessType, phone || null, email, location || null]
    )
    const businessId = assertSafeBusinessId(createdId(businessResult, 'business'))

    await tx.execute(
      'INSERT INTO branches (business_id, name, location, is_default) VALUES (?, ?, ?, 1)',
      [businessId, 'Main Branch', location || null]
    )
    await tx.execute(
      `INSERT INTO business_members
        (business_id, user_id, email, full_name, phone, role, status)
       VALUES (?, ?, ?, ?, ?, 'owner', 'active')`,
      [businessId, userId, email, ownerName, phone || null]
    )
    await tx.execute(
      `INSERT INTO subscriptions (business_id, plan_id, status, trial_ends_at, created_at)
       VALUES (?, ?, 'trial', ?, ?)`,
      [businessId, plan.id, databaseTimestamp(trialEndsAt), databaseTimestamp(startedAt)]
    )
    await tx.execute(
      'INSERT INTO notifications (business_id, type, title, message) VALUES (?, ?, ?, ?)',
      [businessId, 'welcome', 'Welcome to HESABU HELA', 'Your 7-day free trial has started. Add your products to begin selling.']
    )
    await writeAudit(tx, businessId, auditAction, 'businesses', businessId, { email })

    const businesses = await tx.select('SELECT * FROM businesses WHERE id = ? LIMIT 1', [businessId])
    if (!businesses[0]) throw new Error('Newly created business could not be read.')
    return { businessId, business: businesses[0] }
  }

  return Object.freeze({
    async register({ businessName, ownerName, email, phone, passwordHash, businessType, location, emailOtpHash }) {
      const startedAt = now()
      const trialEndsAt = new Date(startedAt.getTime() + TRIAL_DURATION_MS)
      const emailOtpExpiresAt = new Date(startedAt.getTime() + EMAIL_OTP_DURATION_MS)
      try {
        return await database.transaction(async (tx) => {
          const existing = await tx.select('SELECT id FROM users WHERE email = ? LIMIT 1', [email])
          if (existing.length) throw accountConflict()

          const plans = await tx.select(
            `SELECT * FROM plans WHERE is_active = 1
             ORDER BY CASE WHEN name IN ('Mwananchi Business', 'Business') THEN 0 ELSE 1 END,
               monthly_price_kes LIMIT 1`
          )
          const plan = plans[0]
          if (!plan) return { kind: 'missing_plan' }

          let userResult
          try {
            userResult = await tx.execute(
              `INSERT INTO users
                (email, password_hash, full_name, phone, email_verified, email_otp_hash,
                 email_otp_expires_at, email_otp_attempts, email_otp_sent_at)
               VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?)`,
              [email, passwordHash, ownerName, phone || null, emailOtpHash,
                databaseTimestamp(emailOtpExpiresAt), databaseTimestamp(startedAt)]
            )
          } catch (error) {
            if (error?.code === 'DUPLICATE_RECORD') throw accountConflict()
            throw error
          }
          const userId = createdId(userResult, 'user')

          const created = await createOwnerBusiness(tx, {
            userId,
            email,
            businessName,
            ownerName,
            phone,
            businessType,
            location,
            plan,
            startedAt,
            trialEndsAt,
            auditAction: 'auth.register',
          })

          return {
            kind: 'pending_verification',
            business: created.business,
            trialStartedAt: startedAt.toISOString(),
            trialEndsAt: trialEndsAt.toISOString(),
            plan,
          }
        })
      } catch (error) {
        if (error?.code === 'EMAIL_ALREADY_REGISTERED') return { kind: 'duplicate_email' }
        throw error
      }
    },

    async createGoogleOAuthState({
      stateHash,
      nonceHash,
      codeVerifier,
      intent,
      userId = null,
      sessionId = null,
      registration = null,
      frontendOrigin,
    }) {
      if (!['login', 'register', 'link'].includes(intent)) {
        throw new TypeError('Invalid Google OAuth intent.')
      }
      const expiresAt = new Date(now().getTime() + GOOGLE_OAUTH_STATE_DURATION_MS)
      const details = registration ?? {}
      await database.transaction(async (tx) => {
        await tx.execute('DELETE FROM google_oauth_states WHERE expires_at <= UTC_TIMESTAMP(3)')
        await tx.execute(
          `INSERT INTO google_oauth_states
            (state_hash, nonce_hash, code_verifier, intent, user_id, business_name, owner_name,
             session_id, phone, business_type, location, frontend_origin, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [stateHash, nonceHash, codeVerifier, intent, userId, details.businessName ?? null,
            details.ownerName ?? null, sessionId, details.phone || null,
            details.businessType ?? null, details.location || null, frontendOrigin,
            databaseTimestamp(expiresAt)]
        )
      })
    },

    async consumeGoogleOAuthState(stateHash) {
      return database.transaction(async (tx) => {
        const states = await tx.select(
          `SELECT state_hash, nonce_hash, code_verifier, intent, user_id, session_id,
            business_name, owner_name, phone, business_type, location, frontend_origin
           FROM google_oauth_states
           WHERE state_hash = ? AND expires_at > UTC_TIMESTAMP(3)
           LIMIT 1 FOR UPDATE`,
          [stateHash]
        )
        await tx.execute('DELETE FROM google_oauth_states WHERE state_hash = ?', [stateHash])
        return states[0] ?? null
      })
    },

    async requiresGoogleOnboarding(session) {
      const userId = Number(session?.user_id)
      const businessId = Number(session?.business_id)
      if (!Number.isSafeInteger(userId) || userId < 1
        || !Number.isSafeInteger(businessId) || businessId < 1) return false
      const rows = await database.select(
        `SELECT business.name, user.email_verified FROM businesses AS business
         JOIN business_members AS member
           ON member.business_id = business.id AND member.user_id = ?
         JOIN users AS user ON user.id = member.user_id
         WHERE business.id = ? AND member.status = 'active' AND member.role = 'owner'
           AND user.google_sub IS NOT NULL
         LIMIT 1`,
        [userId, businessId]
      )
      return Boolean(rows[0] && (
        Number(rows[0].email_verified) !== 1
        || rows[0].name === GOOGLE_ONBOARDING_BUSINESS_NAME
      ))
    },

    async authenticateGoogle({ googleSub, email, fullName, intent }) {
      try {
        return await database.transaction(async (tx) => {
          const linkedUsers = await tx.select(
            'SELECT * FROM users WHERE google_sub = ? LIMIT 1 FOR UPDATE',
            [googleSub]
          )
          const linkedUser = linkedUsers[0]
          if (linkedUser) {
            const memberships = await tx.select(
              `SELECT member.business_id, member.role, member.status,
                      business.name AS business_name
               FROM business_members AS member
               JOIN businesses AS business ON business.id = member.business_id
               WHERE member.user_id = ?
               ORDER BY member.id LIMIT 1`,
              [linkedUser.id]
            )
            const membership = memberships[0]
            if (membership && membership.status !== 'active') return { kind: 'no_membership' }
            const unfinished = !membership
              || membership.business_name === GOOGLE_ONBOARDING_BUSINESS_NAME
            if (Number(linkedUser.email_verified) !== 1 || unfinished) {
              if (Number(linkedUser.email_verified) === 1 || unfinished) {
                await tx.execute(
                  `UPDATE users SET email_verified = 0, email_otp_hash = NULL,
                   email_otp_expires_at = NULL, email_otp_attempts = 0,
                   email_otp_sent_at = NULL WHERE id = ?`,
                  [linkedUser.id]
                )
              }
              await tx.execute('DELETE FROM sessions WHERE user_id = ?', [linkedUser.id])
              return {
                kind: 'pending_registration',
                userId: Number(linkedUser.id),
                step: membership && !unfinished ? 'verification' : 'onboarding',
              }
            }
            const businessId = assertSafeBusinessId(membership.business_id)
            const businesses = await tx.select(
              'SELECT * FROM businesses WHERE id = ? LIMIT 1',
              [businessId]
            )
            if (!businesses[0]) return { kind: 'no_membership' }
            const token = await insertSession(tx, linkedUser.id, businessId)
            await writeAudit(tx, businessId, 'auth.google_login', 'users', linkedUser.id, { email })
            return { kind: 'authenticated', token, business: businesses[0] }
          }

          const emailUsers = await tx.select(
            'SELECT id FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
            [email]
          )
          if (emailUsers.length) return { kind: 'email_conflict' }
          if (intent !== 'register') return { kind: 'unknown_identity' }
          const userResult = await tx.execute(
            `INSERT INTO users
              (email, password_hash, full_name, phone, email_verified, google_sub,
               email_otp_hash, email_otp_expires_at, email_otp_attempts, email_otp_sent_at)
             VALUES (?, NULL, ?, NULL, 0, ?, NULL, NULL, 0, NULL)`,
             [email, fullName, googleSub]
          )
          const userId = createdId(userResult, 'user')
          return {
            kind: 'pending_registration',
            userId,
            step: 'onboarding',
          }
        })
      } catch (error) {
        if (error?.code === 'DUPLICATE_RECORD') return { kind: 'identity_conflict' }
        throw error
      }
    },

    async getPendingGoogleRegistration(userId) {
      if (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1) return { kind: 'not_pending' }
      const users = await database.select(
        `SELECT id, email, full_name, phone,
          GREATEST(0, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3),
            DATE_ADD(email_otp_sent_at, INTERVAL 1 MINUTE))) AS otp_retry_after_seconds
         FROM users
         WHERE id = ? AND google_sub IS NOT NULL AND email_verified = 0 LIMIT 1`,
        [Number(userId)]
      )
      const user = users[0]
      if (!user) return { kind: 'not_pending' }
      const memberships = await database.select(
        `SELECT business.id, business.name, business.phone, member.role, member.status
         FROM business_members AS member
         JOIN businesses AS business ON business.id = member.business_id
         WHERE member.user_id = ? ORDER BY member.id LIMIT 1`,
        [user.id]
      )
      const membership = memberships[0]
      if (!membership) {
        return {
          kind: 'pending',
          step: 'onboarding',
          email: user.email,
          fullName: user.full_name,
          phone: user.phone,
          retryAfterSeconds: Number(user.otp_retry_after_seconds) || 0,
        }
      }
      if (membership.status !== 'active') return { kind: 'not_pending' }
      if (membership.role !== 'owner' && membership.name === GOOGLE_ONBOARDING_BUSINESS_NAME) {
        return { kind: 'not_pending' }
      }
      return {
        kind: 'pending',
        step: membership.name === GOOGLE_ONBOARDING_BUSINESS_NAME ? 'onboarding' : 'verification',
        email: user.email,
        fullName: user.full_name,
        phone: user.phone ?? membership.phone,
        businessName: membership.name === GOOGLE_ONBOARDING_BUSINESS_NAME ? '' : membership.name,
        retryAfterSeconds: Number(user.otp_retry_after_seconds) || 0,
      }
    },

    async completeGoogleOnboarding({ userId, businessName, phone, emailOtpHash }) {
      const normalizedBusinessName = typeof businessName === 'string' ? businessName.trim() : ''
      if (normalizedBusinessName.length < 2 || normalizedBusinessName.length > 191
        || normalizedBusinessName === GOOGLE_ONBOARDING_BUSINESS_NAME) {
        return { kind: 'invalid_business_name' }
      }
      const normalizedPhone = typeof phone === 'string' ? phone.replace(/[\s-]/g, '') : ''
      if (!validKenyanPhone(normalizedPhone)) return { kind: 'invalid_phone' }
      if (typeof emailOtpHash !== 'string' || !/^[a-f0-9]{64}$/.test(emailOtpHash)) {
        throw new TypeError('Google onboarding requires a valid OTP hash.')
      }
      return database.transaction(async (tx) => {
        const users = await tx.select(
          `SELECT id, email, full_name, phone, email_verified, google_sub
           FROM users WHERE id = ? LIMIT 1 FOR UPDATE`,
          [userId]
        )
        const user = users[0]
        if (!user || !user.google_sub || Number(user.email_verified) === 1) return { kind: 'not_pending' }
        const memberships = await tx.select(
          `SELECT business.id, business.name, business.phone, member.role, member.status
           FROM business_members AS member
           JOIN businesses AS business ON business.id = member.business_id
           WHERE member.user_id = ? ORDER BY member.id LIMIT 1 FOR UPDATE`,
          [userId]
        )
        const existingMembership = memberships[0]
        const startedAt = now()
        const expiresAt = new Date(startedAt.getTime() + EMAIL_OTP_DURATION_MS)
        const ownerName = String(user.full_name ?? '').trim() || user.email.split('@')[0]
        const businessType = 'general_retail'
        const location = ''

        if (existingMembership) {
          if (existingMembership.role !== 'owner' || existingMembership.status !== 'active') {
            return { kind: 'membership_conflict' }
          }
          if (existingMembership.name !== GOOGLE_ONBOARDING_BUSINESS_NAME) {
            return {
              kind: 'already_onboarded',
              email: user.email,
              businessName: existingMembership.name,
            }
          }
          const recent = await tx.select(
            `SELECT email_otp_sent_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) AS recently_sent,
             GREATEST(1, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3),
               DATE_ADD(email_otp_sent_at, INTERVAL 1 MINUTE))) AS retry_after_seconds
             FROM users WHERE id = ?`,
            [userId]
          )
          if (Number(recent[0]?.recently_sent) === 1) {
            return {
              kind: 'rate_limited',
              retryAfterSeconds: Math.min(60, Number(recent[0]?.retry_after_seconds) || 60),
            }
          }
          await tx.execute(
            `UPDATE businesses
             SET name = ?, business_type = ?, phone = ?, updated_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND name = ?`,
            [normalizedBusinessName, businessType, normalizedPhone, existingMembership.id,
              GOOGLE_ONBOARDING_BUSINESS_NAME]
          )
          await tx.execute(
            `UPDATE business_members SET full_name = ?, phone = ?
             WHERE business_id = ? AND user_id = ? AND role = 'owner' AND status = 'active'`,
            [ownerName, normalizedPhone, existingMembership.id, userId]
          )
          await tx.execute(
            `UPDATE users SET phone = ?, email_otp_hash = ?, email_otp_expires_at = ?,
             email_otp_attempts = 0, email_otp_sent_at = UTC_TIMESTAMP(3)
             WHERE id = ? AND email_verified = 0 AND google_sub IS NOT NULL`,
            [normalizedPhone, emailOtpHash, databaseTimestamp(expiresAt), userId]
          )
          await writeAudit(tx, existingMembership.id, 'auth.google_onboarding', 'businesses',
            existingMembership.id, { businessName: normalizedBusinessName, phone: normalizedPhone })
          const updated = await tx.select('SELECT * FROM businesses WHERE id = ? LIMIT 1', [existingMembership.id])
          return {
            kind: 'pending_verification',
            email: user.email,
            business: updated[0] ?? null,
          }
        }

        const plans = await tx.select(
          `SELECT * FROM plans WHERE is_active = 1
           ORDER BY CASE WHEN name IN ('Mwananchi Business', 'Business') THEN 0 ELSE 1 END,
             monthly_price_kes LIMIT 1`
        )
        const plan = plans[0]
        if (!plan) return { kind: 'missing_plan' }
        const trialEndsAt = new Date(startedAt.getTime() + TRIAL_DURATION_MS)
        await tx.execute(
          `UPDATE users SET phone = ?, email_otp_hash = ?, email_otp_expires_at = ?,
           email_otp_attempts = 0, email_otp_sent_at = UTC_TIMESTAMP(3)
           WHERE id = ? AND email_verified = 0 AND google_sub IS NOT NULL`,
          [normalizedPhone, emailOtpHash, databaseTimestamp(expiresAt), userId]
        )
        const created = await createOwnerBusiness(tx, {
          userId,
          email: user.email,
          businessName: normalizedBusinessName,
          ownerName,
          phone: normalizedPhone,
          businessType,
          location,
          plan,
          startedAt,
          trialEndsAt,
          auditAction: 'auth.google_onboarding',
        })
        return {
          kind: 'pending_verification',
          email: user.email,
          business: created.business,
          trialStartedAt: startedAt.toISOString(),
          trialEndsAt: trialEndsAt.toISOString(),
        }
      })
    },

    async linkGoogleIdentity({ userId, sessionId, googleSub, email }) {
      try {
        return await database.transaction(async (tx) => {
          const sessions = await tx.select(
            `SELECT session.id FROM sessions AS session
             JOIN business_members AS member
               ON member.business_id = session.business_id AND member.user_id = session.user_id
             WHERE session.id = ? AND session.user_id = ?
               AND session.expires_at > UTC_TIMESTAMP(3) AND member.status = 'active'
             LIMIT 1 FOR UPDATE`,
            [sessionId, userId]
          )
          if (!sessions[0]) return { kind: 'session_expired' }
          const users = await tx.select('SELECT id, email, google_sub FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [userId])
          const user = users[0]
          if (!user) return { kind: 'account_not_found' }
          const memberships = await tx.select(
            `SELECT business_id FROM business_members
             WHERE user_id = ? AND status = 'active' ORDER BY id LIMIT 1`,
            [userId]
          )
          if (!memberships[0]) return { kind: 'no_membership' }
          const existingIdentity = await tx.select(
            'SELECT id FROM users WHERE google_sub = ? LIMIT 1 FOR UPDATE',
            [googleSub]
          )
          if (existingIdentity[0] && String(existingIdentity[0].id) !== String(userId)) {
            return { kind: 'identity_conflict' }
          }
          if (user.google_sub) {
            return user.google_sub === googleSub
              ? { kind: 'already_linked' }
              : { kind: 'identity_conflict' }
          }
          const emailOwners = await tx.select(
            'SELECT id FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
            [email]
          )
          if (emailOwners[0] && String(emailOwners[0].id) !== String(userId)) {
            return { kind: 'email_conflict' }
          }

          await tx.execute(
            'UPDATE users SET google_sub = ? WHERE id = ? AND google_sub IS NULL',
            [googleSub, userId]
          )
          await writeAudit(tx, memberships[0].business_id, 'auth.google_link', 'users', userId, { email })
          return { kind: 'linked' }
        })
      } catch (error) {
        if (error?.code === 'DUPLICATE_RECORD') return { kind: 'identity_conflict' }
        throw error
      }
    },

    async verifyEmail({ email, codeHash }) {
      return database.transaction(async (tx) => {
        const users = await tx.select(
          `SELECT user.*, (user.email_otp_expires_at > UTC_TIMESTAMP(3)) AS email_otp_current
           FROM users AS user WHERE user.email = ? LIMIT 1 FOR UPDATE`,
          [email]
        )
        const user = users[0]
        if (!user || Number(user.email_verified) === 1) return { kind: 'invalid_code' }
        if (Number(user.email_otp_attempts) >= EMAIL_OTP_MAX_ATTEMPTS) return { kind: 'too_many_attempts' }
        if (!user.email_otp_hash || Number(user.email_otp_current) !== 1) {
          await tx.execute(
            `UPDATE users SET email_otp_hash = NULL, email_otp_expires_at = NULL
             WHERE id = ? AND email_verified = 0`,
            [user.id]
          )
          return { kind: 'expired_code' }
        }
        const actualHash = Buffer.from(String(user.email_otp_hash), 'hex')
        const submittedHash = Buffer.from(String(codeHash), 'hex')
        if (actualHash.length !== submittedHash.length
          || !crypto.timingSafeEqual(actualHash, submittedHash)) {
          const attempts = Number(user.email_otp_attempts) + 1
          await tx.execute('UPDATE users SET email_otp_attempts = ? WHERE id = ?', [attempts, user.id])
          return { kind: attempts >= EMAIL_OTP_MAX_ATTEMPTS ? 'too_many_attempts' : 'invalid_code' }
        }

        const memberships = await tx.select(
          `SELECT member.business_id, member.role, member.status,
                  business.name AS business_name
           FROM business_members AS member
           JOIN businesses AS business ON business.id = member.business_id
           WHERE member.user_id = ? AND member.status = 'active'
           ORDER BY member.id LIMIT 1`,
          [user.id]
        )
        if (!memberships[0]) return { kind: 'onboarding_required' }
        if (user.google_sub && memberships[0].business_name === GOOGLE_ONBOARDING_BUSINESS_NAME) {
          return { kind: 'onboarding_required' }
        }
        if (user.google_sub && memberships[0].status !== 'active') return { kind: 'onboarding_required' }
        const businessId = assertSafeBusinessId(memberships[0].business_id)
        const businesses = await tx.select('SELECT * FROM businesses WHERE id = ? LIMIT 1', [businessId])
        if (!businesses[0]) return { kind: 'onboarding_required' }
        await tx.execute(
          `UPDATE users SET email_verified = 1, email_otp_hash = NULL,
           email_otp_expires_at = NULL, email_otp_attempts = 0 WHERE id = ? AND email_verified = 0`,
          [user.id]
        )
        const token = await insertSession(tx, user.id, businessId)
        await writeAudit(tx, businessId, 'auth.email_verified', 'users', user.id, { email })
        return { kind: 'authenticated', token, business: businesses[0] }
      })
    },

    async resendEmailOtp({ email, codeHash }) {
      return database.transaction(async (tx) => {
        const users = await tx.select(
          'SELECT id, email_verified, email_otp_sent_at FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
          [email]
        )
        const user = users[0]
        if (!user || Number(user.email_verified) === 1) return { kind: 'accepted', shouldSend: false }
        const recent = await tx.select(
          `SELECT email_otp_sent_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) AS recently_sent,
             GREATEST(1, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3),
               DATE_ADD(email_otp_sent_at, INTERVAL 1 MINUTE))) AS retry_after_seconds
           FROM users WHERE id = ?`,
          [user.id]
        )
        if (Number(recent[0]?.recently_sent) === 1) {
          return {
            kind: 'rate_limited',
            retryAfterSeconds: Math.min(60, Number(recent[0]?.retry_after_seconds) || 60),
          }
        }
        await tx.execute(
          `UPDATE users SET email_otp_hash = ?,
           email_otp_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ${EMAIL_OTP_VALIDITY_MINUTES} MINUTE),
           email_otp_attempts = 0, email_otp_sent_at = UTC_TIMESTAMP(3)
           WHERE id = ? AND email_verified = 0`,
          [codeHash, user.id]
        )
        return { kind: 'accepted', shouldSend: true }
      })
    },

    async login({ email, password, businessId, verifyPassword }) {
      return database.transaction(async (tx) => {
        const users = await tx.select('SELECT * FROM users WHERE email = ? LIMIT 1', [email])
        const user = users[0]
        if (!user || !verifyPassword(password, user.password_hash)) return { kind: 'invalid_credentials' }
        if (Number(user.email_verified) !== 1) return { kind: 'email_unverified' }

        const memberships = businessId
          ? await tx.select(
            `SELECT member.*, business.name AS business_name
             FROM business_members AS member
             JOIN businesses AS business ON business.id = member.business_id
             WHERE member.email = ? AND member.business_id = ? AND member.user_id = ?
               AND member.status = 'active' LIMIT 1`,
            [email, businessId, user.id]
          )
          : await tx.select(
            `SELECT member.*, business.name AS business_name
             FROM business_members AS member
             JOIN businesses AS business ON business.id = member.business_id
             WHERE member.email = ? AND member.user_id = ? AND member.status = 'active'
             ORDER BY member.id LIMIT 1`,
            [email, user.id]
          )
        const membership = memberships[0]
        if (!membership) return { kind: 'no_membership' }

        const token = await insertSession(tx, user.id, assertSafeBusinessId(membership.business_id))
        await writeAudit(tx, membership.business_id, 'auth.login', 'users', user.id, { email })
        const businesses = await tx.select(
          'SELECT * FROM businesses WHERE id = ? LIMIT 1',
          [membership.business_id]
        )
        if (!businesses[0]) return { kind: 'no_membership' }
        return { kind: 'authenticated', token, business: businesses[0] }
      })
    },

    async findSession(token) {
      if (!token) return null
      const sessions = await database.select(
        `SELECT session.id, session.user_id, session.business_id, session.expires_at,
          member.role, member.status
         FROM sessions AS session
         JOIN business_members AS member
           ON member.business_id = session.business_id AND member.user_id = session.user_id
         WHERE session.token_hash = ? AND session.expires_at > UTC_TIMESTAMP(3)
           AND member.status = 'active'
         LIMIT 1`,
        [tokenHash(token)]
      )
      return sessions[0] ?? null
    },

    async resolveRole(session) {
      if (!session) return null
      const memberships = await database.select(
        `SELECT role FROM business_members
         WHERE business_id = ? AND user_id = ? AND status = 'active' LIMIT 1`,
        [session.business_id, session.user_id]
      )
      return memberships[0]?.role ?? null
    },

    async logout(session) {
      if (!session) return
      await database.execute(
        'DELETE FROM sessions WHERE id = ? AND user_id = ? AND business_id = ?',
        [session.id, session.user_id, session.business_id]
      )
    },

    async getBootstrap(session) {
      const businessId = assertSafeBusinessId(session.business_id)
      const businesses = await database.select(
        `SELECT business.* FROM businesses AS business
         WHERE business.id = ? AND EXISTS (
           SELECT 1 FROM business_members AS member
           WHERE member.business_id = business.id AND member.user_id = ?
             AND member.status = 'active'
         ) LIMIT 1`,
        [businessId, session.user_id]
      )
      const business = businesses[0]
      if (!business) return null
      const [branches, subscriptions, members] = await Promise.all([
        database.select(
          'SELECT * FROM branches WHERE business_id = ? AND is_active = 1 ORDER BY is_default DESC, id',
          [businessId]
        ),
        database.select('SELECT * FROM subscriptions WHERE business_id = ? LIMIT 1', [businessId]),
        database.select(
          `SELECT id, business_id, user_id, email, full_name, role, status, phone
           FROM business_members WHERE business_id = ? AND user_id = ? AND status = 'active' ORDER BY id LIMIT 1`,
          [businessId, session.user_id]
        ),
      ])
      const subscription = subscriptions[0] ?? null
      const plans = subscription
        ? await database.select('SELECT * FROM plans WHERE id = ? LIMIT 1', [subscription.plan_id])
        : []
      return {
        business,
        branches,
        subscription,
        plan: plans[0] ?? null,
        member: members[0] ?? null,
      }
    },

    async getPlans() {
      return database.select('SELECT * FROM plans WHERE is_active = 1 ORDER BY sort_order')
    },

    async getSubscription(businessId) {
      const [subscriptions, payments] = await Promise.all([
        database.select('SELECT * FROM subscriptions WHERE business_id = ? LIMIT 1', [businessId]),
        database.select(
          `SELECT id, business_id, subscription_id, plan_id, amount_kes, method, status,
            mpesa_checkout_request_id, mpesa_receipt_number, phone_number, idempotency_key,
            created_at, updated_at
           FROM payment_transactions WHERE business_id = ? ORDER BY created_at DESC, id DESC LIMIT 20`,
          [businessId]
        ),
      ])
      const subscription = subscriptions[0] ?? null
      const plans = subscription
        ? await database.select('SELECT * FROM plans WHERE id = ? LIMIT 1', [subscription.plan_id])
        : []
      return { subscription, plan: plans[0] ?? null, payments }
    },

    async getPayment(businessId, paymentId) {
      const payments = await database.select(
        `SELECT id, amount_kes, method, status, mpesa_checkout_request_id,
          mpesa_merchant_request_id, mpesa_receipt_number, created_at
         FROM payment_transactions WHERE id = ? AND business_id = ? LIMIT 1`,
        [paymentId, businessId]
      )
      return payments[0] ?? null
    },
  })
}
