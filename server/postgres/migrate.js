import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPostgresPool } from './pool.js'

const defaultMigrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')
const migrationFilePattern = /^(\d+)_([a-z0-9_]+)\.sql$/
const advisoryLockId = 7_221_047_301

export async function runMigrations(pool, { migrationsDir = defaultMigrationsDir } = {}) {
  const fileNames = (await fs.readdir(migrationsDir))
    .filter((name) => migrationFilePattern.test(name))
    .sort((left, right) => Number(left.match(migrationFilePattern)[1]) - Number(right.match(migrationFilePattern)[1]))
  const migrations = fileNames.map((fileName) => {
    const [, version, name] = fileName.match(migrationFilePattern)
    return { version: Number(version), name, fileName }
  })
  if (new Set(migrations.map((migration) => migration.version)).size !== migrations.length) {
    throw new Error('Migration filenames must have unique numeric versions')
  }

  const client = await pool.connect()
  const applied = []
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
    for (const migration of migrations) {
      const sql = await fs.readFile(path.join(migrationsDir, migration.fileName), 'utf8')
      const checksum = createHash('sha256').update(sql).digest('hex')

      await client.query('BEGIN')
      try {
        await client.query('SELECT pg_advisory_xact_lock($1)', [advisoryLockId])
        const existing = await client.query(
          'SELECT name, checksum FROM public.schema_migrations WHERE version = $1',
          [migration.version]
        )
        if (existing.rowCount) {
          if (existing.rows[0].name !== migration.name || existing.rows[0].checksum !== checksum) {
            throw new Error(`Applied migration ${migration.version} has changed; add a new migration instead`)
          }
          await client.query('COMMIT')
          continue
        }

        await client.query(sql)
        await client.query(
          'INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
          [migration.version, migration.name, checksum]
        )
        await client.query('COMMIT')
        applied.push(migration.version)
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      }
    }
    return applied
  } finally {
    client.release()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pool = createPostgresPool()
  try {
    const applied = await runMigrations(pool)
    console.log(`PostgreSQL migrations complete. Applied: ${applied.length ? applied.join(', ') : 'none'}`)
  } finally {
    await pool.end()
  }
}
