import crypto from 'node:crypto'

export const GOOGLE_ONBOARDING_BUSINESS_NAME = 'Google Business (Onboarding)'

const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000
const TRIAL_DURATION_MS = 30 * 24 * 60 * 60 * 1000
const EMAIL_OTP_DURATION_MS = 10 * 60 * 1000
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
      [businessId, 'welcome', 'Welcome to HESABU HELA', 'Your 30-day free trial has started. Add your products to begin selling.']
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

    async authenticateGoogle({ googleSub, email, fullName, intent, registration = null }) {
      try {
        return await database.transaction(async (tx) => {
          const linkedUsers = await tx.select(
            'SELECT * FROM users WHERE google_sub = ? LIMIT 1 FOR UPDATE',
            [googleSub]
          )
          const linkedUser = linkedUsers[0]
          if (linkedUser) {
            if (Number(linkedUser.email_verified) !== 1) return { kind: 'identity_conflict' }
            const memberships = await tx.select(
              `SELECT member.business_id FROM business_members AS member
               WHERE member.user_id = ? AND member.status = 'active'
               ORDER BY member.id LIMIT 1`,
              [linkedUser.id]
            )
            if (!memberships[0]) return { kind: 'no_membership' }
            const businessId = assertSafeBusinessId(memberships[0].business_id)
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

          const plans = await tx.select(
            `SELECT * FROM plans WHERE is_active = 1
             ORDER BY CASE WHEN name IN ('Mwananchi Business', 'Business') THEN 0 ELSE 1 END,
               monthly_price_kes LIMIT 1`
          )
          const plan = plans[0]
          if (!plan) return { kind: 'missing_plan' }

          const startedAt = now()
          const trialEndsAt = new Date(startedAt.getTime() + TRIAL_DURATION_MS)
          const businessName = typeof registration?.businessName === 'string' && registration.businessName.trim()
             ? registration.businessName.trim()
             : GOOGLE_ONBOARDING_BUSINESS_NAME
          const ownerName = typeof registration?.ownerName === 'string' && registration.ownerName.trim()
             ? registration.ownerName.trim()
             : fullName
          const phone = typeof registration?.phone === 'string' ? registration.phone.trim() : ''
          const businessType = typeof registration?.businessType === 'string' && registration.businessType.trim()
             ? registration.businessType.trim()
             : 'general_retail'
          const location = typeof registration?.location === 'string' ? registration.location.trim() : ''
          const onboardingRequired = businessName === GOOGLE_ONBOARDING_BUSINESS_NAME
          const userResult = await tx.execute(
            `INSERT INTO users
              (email, password_hash, full_name, phone, email_verified, google_sub,
               email_otp_hash, email_otp_expires_at, email_otp_attempts, email_otp_sent_at)
             VALUES (?, NULL, ?, ?, 1, ?, NULL, NULL, 0, NULL)`,
             [email, ownerName, phone || null, googleSub]
          )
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
            auditAction: 'auth.google_register',
          })
          const token = await insertSession(tx, userId, created.businessId)
          return {
            kind: 'authenticated',
            token,
            business: created.business,
            registration: true,
            onboardingRequired,
          }
        })
      } catch (error) {
        if (error?.code === 'DUPLICATE_RECORD') return { kind: 'identity_conflict' }
        throw error
      }
    },

    async completeGoogleOnboarding({ userId, businessId, businessName, ownerName, phone, businessType, location }) {
      return database.transaction(async (tx) => {
        const memberships = await tx.select(
          `SELECT id FROM business_members
           WHERE business_id = ? AND user_id = ? AND role = 'owner' AND status = 'active'
           LIMIT 1 FOR UPDATE`,
          [businessId, userId]
        )
        if (!memberships[0]) return { kind: 'no_membership' }
        const businesses = await tx.select(
          'SELECT id, name FROM businesses WHERE id = ? LIMIT 1 FOR UPDATE',
          [businessId]
        )
        if (!businesses[0]) return { kind: 'no_membership' }

        await tx.execute(
          `UPDATE businesses
           SET name = ?, business_type = ?, phone = ?, location = ?, updated_at = UTC_TIMESTAMP(3)
           WHERE id = ?`,
          [businessName, businessType, phone || null, location || null, businessId]
        )
        await tx.execute(
          `UPDATE business_members
           SET full_name = ?, phone = ?
           WHERE business_id = ? AND user_id = ? AND role = 'owner'`,
          [ownerName, phone || null, businessId, userId]
        )
        await tx.execute(
          `UPDATE users SET full_name = ?, phone = ?
           WHERE id = ?`,
          [ownerName, phone || null, userId]
        )
        await tx.execute(
          `UPDATE branches SET name = 'Main Branch', location = ?
           WHERE business_id = ? AND is_default = 1`,
          [location || null, businessId]
        )
        await writeAudit(tx, businessId, 'auth.google_onboarding', 'businesses', businessId, {
          businessName,
          businessType,
        })
        const updated = await tx.select('SELECT * FROM businesses WHERE id = ? LIMIT 1', [businessId])
        return { kind: 'completed', business: updated[0] ?? null }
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

        await tx.execute(
          `UPDATE users SET email_verified = 1, email_otp_hash = NULL,
           email_otp_expires_at = NULL, email_otp_attempts = 0 WHERE id = ? AND email_verified = 0`,
          [user.id]
        )
        const memberships = await tx.select(
          `SELECT member.business_id FROM business_members AS member
           WHERE member.user_id = ? AND member.status = 'active'
           ORDER BY member.id LIMIT 1`,
          [user.id]
        )
        if (!memberships[0]) return { kind: 'no_membership' }
        const businessId = assertSafeBusinessId(memberships[0].business_id)
        const token = await insertSession(tx, user.id, businessId)
        await writeAudit(tx, businessId, 'auth.email_verified', 'users', user.id, { email })
        const businesses = await tx.select('SELECT * FROM businesses WHERE id = ? LIMIT 1', [businessId])
        if (!businesses[0]) throw new Error('Verified account business could not be read.')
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
          `SELECT email_otp_sent_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 1 MINUTE) AS recently_sent
           FROM users WHERE id = ?`,
          [user.id]
        )
        if (Number(recent[0]?.recently_sent) === 1) return { kind: 'accepted', shouldSend: false }
        await tx.execute(
          `UPDATE users SET email_otp_hash = ?,
           email_otp_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 10 MINUTE),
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
      const [branches, subscriptions, owners] = await Promise.all([
        database.select(
          'SELECT * FROM branches WHERE business_id = ? AND is_active = 1 ORDER BY is_default DESC, id',
          [businessId]
        ),
        database.select('SELECT * FROM subscriptions WHERE business_id = ? LIMIT 1', [businessId]),
        database.select(
          `SELECT id, business_id, user_id, email, full_name, role, status, phone
           FROM business_members WHERE business_id = ? AND role = 'owner' ORDER BY id LIMIT 1`,
          [businessId]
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
        owner: owners[0] ?? null,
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
