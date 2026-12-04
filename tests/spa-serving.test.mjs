import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startApp, register } from './helpers.mjs'

const { base, server } = await startApp()

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve())
}))

test('serves the React app and keeps unknown API paths out of the SPA fallback', async () => {
  const indexHtml = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')

  for (const route of ['/', '/signup']) {
    const response = await fetch(`${base}${route}`)
    assert.equal(response.status, 200)
    assert.equal(await response.text(), indexHtml)
  }

  const health = await fetch(`${base}/api/health`)
  assert.equal(health.status, 200)
  assert.deepEqual(await health.json(), { ok: true, service: 'hesabuhela-api' })

  const protectedApi = await fetch(`${base}/api/products`)
  assert.equal(protectedApi.status, 401)

  const account = await register(base)
  const unknownApi = await fetch(`${base}/api/__spa_fallback_probe__`, {
    headers: { Authorization: `Bearer ${account.token}` },
  })
  assert.equal(unknownApi.status, 404)
  assert.match(unknownApi.headers.get('content-type'), /application\/json/)
  assert.deepEqual(await unknownApi.json(), { error: 'API route not found.' })
})
