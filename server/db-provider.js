export function resolveDatabaseProvider(env = process.env) {
  const provider = String(env.DB_PROVIDER ?? 'sqlite').trim().toLowerCase() || 'sqlite'
  if (provider !== 'sqlite' && provider !== 'mariadb') {
    throw new Error('Unsupported DB_PROVIDER. Use "sqlite" or "mariadb".')
  }
  return provider
}

export function assertActiveDatabaseProvider(provider, env = process.env) {
  const isProduction = String(env.NODE_ENV ?? '').trim().toLowerCase() === 'production'
  if (isProduction && provider !== 'mariadb') {
    throw new Error('Production requires DB_PROVIDER=mariadb; SQLite cannot be used in production.')
  }

  if (provider === 'sqlite' && !isProduction) return provider
  if (provider === 'mariadb') return provider

  throw new Error('The configured database provider is not supported by this runtime.')
}
