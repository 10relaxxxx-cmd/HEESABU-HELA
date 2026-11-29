import pg from 'pg'

export function createPostgresPool(env = process.env) {
  const connectionString = env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create a PostgreSQL connection pool')
  }

  const max = Number(env.POSTGRES_POOL_MAX ?? 5)
  if (!Number.isInteger(max) || max < 1 || max > 20) {
    throw new Error('POSTGRES_POOL_MAX must be an integer between 1 and 20')
  }

  return new pg.Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  })
}

export async function checkPostgresReadiness(pool, requiredVersion = 1) {
  if (!Number.isInteger(requiredVersion) || requiredVersion < 1) {
    throw new Error('requiredVersion must be a positive migration version')
  }
  await pool.query('SELECT 1')
  const result = await pool.query(
    'SELECT version, name FROM public.schema_migrations ORDER BY version DESC LIMIT 1'
  )
  const latestMigration = result.rows[0] ?? null
  return {
    ready: latestMigration !== null && latestMigration.version >= requiredVersion,
    latestMigration,
  }
}
