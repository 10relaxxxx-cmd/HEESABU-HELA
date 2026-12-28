import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import test from 'node:test'
import { mountFrontendServing, resolveFrontendDirectory } from '../server/frontend-serving.js'

async function startFrontendServer(frontendDirectory, { production = false } = {}) {
  const app = express()
  app.use('/api', (_req, res) => res.status(404).json({ error: 'API route not found.' }))
  mountFrontendServing(app, frontendDirectory, { production })
  const server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
    }),
  }
}

test('frontend directory uses FRONTEND_DIST_DIR and deployment-safe defaults', () => {
  assert.equal(
    resolveFrontendDirectory({
      env: { NODE_ENV: 'production', FRONTEND_DIST_DIR: 'C:\\deploy\\frontend' },
      serverDirectory: 'C:\\deploy\\hesabuhela-api\\server',
    }),
    path.resolve('C:\\deploy\\frontend')
  )
  assert.equal(
    resolveFrontendDirectory({
      env: { NODE_ENV: 'production' },
      serverDirectory: path.join(os.tmpdir(), 'silverbo', 'hesabuhela-api', 'server'),
    }),
    path.join(os.tmpdir(), 'silverbo', 'kinyua.co.ke')
  )
  assert.equal(
    resolveFrontendDirectory({
      env: { NODE_ENV: 'development' },
      serverDirectory: path.join(os.tmpdir(), 'hesabuhela-api', 'server'),
    }),
    path.join(os.tmpdir(), 'hesabuhela-api', 'dist')
  )
})

test('SPA routes and static assets are served without swallowing API 404s', async (t) => {
  const frontendDirectory = await mkdtemp(path.join(os.tmpdir(), 'hh-frontend-'))
  await writeFile(path.join(frontendDirectory, 'index.html'), '<main>HESABU HELA SPA</main>')
  await mkdirAssets(frontendDirectory)
  const server = await startFrontendServer(frontendDirectory, { production: true })
  t.after(async () => {
    await server.close()
    await rm(frontendDirectory, { recursive: true, force: true })
  })

  for (const route of ['/business-onboarding', '/sign-in', '/sign-up']) {
    const response = await fetch(`${server.base}${route}`)
    assert.equal(response.status, 200, route)
    assert.equal(await response.text(), '<main>HESABU HELA SPA</main>', route)
  }

  const asset = await fetch(`${server.base}/assets/app.js`)
  assert.equal(asset.status, 200)
  assert.equal(await asset.text(), 'window.appReady = true')

  const api = await fetch(`${server.base}/api/not-a-route`)
  assert.equal(api.status, 404)
  assert.match(api.headers.get('content-type'), /application\/json/)
  assert.deepEqual(await api.json(), { error: 'API route not found.' })
})

test('production startup fails clearly when the frontend index is missing', async () => {
  const missingDirectory = path.join(os.tmpdir(), 'hh-missing-frontend')
  assert.throws(
    () => mountFrontendServing(express(), missingDirectory, { production: true }),
    /Production frontend index\.html is missing/
  )
})

async function mkdirAssets(frontendDirectory) {
  const assetsDirectory = path.join(frontendDirectory, 'assets')
  await mkdir(assetsDirectory)
  await writeFile(path.join(assetsDirectory, 'app.js'), 'window.appReady = true')
}
