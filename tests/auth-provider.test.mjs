import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('unsupported authentication providers fail startup explicitly', () => {
  for (const provider of ['supabase', 'postgres']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-auth-provider-'))
    try {
      const dbPath = path.join(dir, 'test.db')
      const env = {
        ...process.env,
        AUTH_PROVIDER: provider,
        DB_PATH: dbPath,
        NODE_ENV: 'test',
        SEED_DEMO: '0',
      }
      delete env.SUPABASE_URL
      delete env.SUPABASE_ANON_KEY

      const result = spawnSync(process.execPath, ['--input-type=module', '-e', "import('./server/index.js')"], {
        cwd: process.cwd(),
        env,
        encoding: 'utf8',
      })

      assert.notEqual(result.status, 0, `${provider} should not start`)
      assert.match(result.stderr, /Unsupported AUTH_PROVIDER/)
      assert.match(result.stderr, /Only "sqlite" is supported/)
      assert.equal(fs.existsSync(dbPath), false, 'SQLite must not be opened for an unsupported provider')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('the obsolete Supabase STK path is disabled and no longer authenticates Supabase users', () => {
  const source = fs.readFileSync(new URL('../supabase/functions/mpesa-stk-push/index.ts', import.meta.url), 'utf8')
  assert.match(source, /status: 410/)
  assert.doesNotMatch(source, /auth\.getUser|createClient/)
})
