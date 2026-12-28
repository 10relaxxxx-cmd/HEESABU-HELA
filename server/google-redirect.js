export function googleCallbackRedirect(result, allowedOrigins) {
  let path
  let status

  if (result.kind === 'pending_registration') {
    path = result.step === 'verification'
      ? '/google-email-verification'
      : '/business-onboarding'
    status = 'pending'
  } else if (result.kind === 'authenticated') {
    path = result.intent === 'register' ? '/signup' : '/signin'
    status = 'success'
  } else if (result.kind === 'linked' || result.kind === 'already_linked') {
    path = '/app/settings'
    status = 'linked'
  } else {
    status = result.kind === 'cancelled' ? 'cancelled' : 'failed'
    path = result.intent === 'link'
      ? '/app/settings'
      : result.intent === 'register' ? '/signup' : '/signin'
  }

  const safeOrigin = allowedOrigins.has(result.frontendOrigin)
    ? result.frontendOrigin
    : allowedOrigins.values().next().value
  const query = new URLSearchParams({ google: status })
  return safeOrigin ? `${safeOrigin}${path}?${query}` : `${path}?${query}`
}
