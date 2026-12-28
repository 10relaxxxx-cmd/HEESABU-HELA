const GOOGLE_ONBOARDING_ALLOWED_REQUESTS = new Set([
  'POST /api/auth/google/onboarding',
  'POST /api/auth/logout',
])

export function createGoogleOnboardingGuard(auth) {
  if (!auth || typeof auth.requiresGoogleOnboarding !== 'function') {
    throw new TypeError('Google onboarding guard requires an auth service.')
  }

  return async function googleOnboardingGuard(req, res, next) {
    if (!req.session || GOOGLE_ONBOARDING_ALLOWED_REQUESTS.has(`${req.method} ${req.path}`)) {
      return next()
    }

    try {
      if (!await auth.requiresGoogleOnboarding(req.session)) return next()
      return res.status(403).json({
        code: 'GOOGLE_REGISTRATION_INCOMPLETE',
        error: 'Complete business onboarding and email verification before accessing business data.',
      })
    } catch (error) {
      return next(error)
    }
  }
}
