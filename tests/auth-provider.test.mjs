import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('unsupported authentication providers fail startup explicitly', () => {
  for (const provider of ['supabase', 'sqlite', 'postgres']) {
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
      assert.match(result.stderr, /Only "express" is supported/)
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

test('the legacy Supabase M-Pesa callback is disabled and archived outside deployable functions', () => {
  const callback = fs.readFileSync(new URL('../supabase/functions/mpesa-callback/index.ts', import.meta.url), 'utf8')
  const archive = fs.readFileSync(new URL('../supabase/legacy/mpesa-callback.ts', import.meta.url), 'utf8')
  const packageJson = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  assert.match(callback, /status: 410/)
  assert.doesNotMatch(callback, /createClient|complete_mpesa_payment|Deno\.env/)
  assert.match(archive, /ARCHIVED LEGACY IMPLEMENTATION ONLY/)
  assert.match(archive, /complete_mpesa_payment/)
  assert.equal(Object.values(packageJson.scripts).some((script) => /supabase\s+functions\s+deploy/i.test(script)), false)
})
