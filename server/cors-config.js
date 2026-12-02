const developmentOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]

export function getCorsOrigins(env = process.env) {
  const configured = typeof env.CORS_ORIGINS === 'string'
    ? env.CORS_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
    : []
  const isProduction = env.NODE_ENV === 'production'

  if (isProduction && configured.length === 0) {
    throw new Error('CORS_ORIGINS must contain the approved HTTPS frontend origin in production')
  }

  const origins = configured.length ? configured : (isProduction ? [] : developmentOrigins)
  for (const origin of origins) {
    let parsed
    try {
      parsed = new URL(origin)
    } catch {
      throw new Error('CORS_ORIGINS must contain valid origin URLs')
    }
    if (parsed.origin !== origin || !['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('CORS_ORIGINS must contain origins without paths, queries, or fragments')
    }
    if (isProduction && parsed.protocol !== 'https:') {
      throw new Error('CORS_ORIGINS must use HTTPS in production')
    }
  }
  return new Set(origins)
}

export function isCorsOriginAllowed(origin, origins) {
  return !origin || origins.has(origin)
}
