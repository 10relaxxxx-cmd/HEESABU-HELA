export function resolveDatabaseProvider(env = process.env) {
  const provider = String(env.DB_PROVIDER ?? 'sqlite').trim().toLowerCase() || 'sqlite'
  if (provider !== 'sqlite' && provider !== 'mariadb') {
    throw new Error('Unsupported DB_PROVIDER. Use "sqlite" or "mariadb".')
  }
  return provider
}

export function assertActiveDatabaseProvider(provider) {
  if (provider !== 'sqlite') {
    throw new Error('MariaDB is preparation-only. Set DB_PROVIDER=sqlite; MariaDB is not active.')
  }
  return provider
}
