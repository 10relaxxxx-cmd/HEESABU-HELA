import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { startApp, api, register, createProduct } from './helpers.mjs'
const { base, server } = await startApp({ AI_OLLAMA_MODEL: '' })
after(() => server.close())

test('assistant requires auth and scopes requests to the authenticated business', async () => {
  const first = await register(base, { businessName: 'Assistant First' })
  const second = await register(base, { businessName: 'Assistant Other' })
  const post = (body, token) => api(base, 'POST', '/api/ai/chat', { token, body })
  assert.equal((await post({ message: 'Low stock' })).status, 401)
  await createProduct(base, first.token, { name: 'First Flour' })
  await createProduct(base, second.token, { name: 'Other Confidential Product' })
  const out = await post({ message: 'Low stock' }, first.token)
  assert.equal(out.status, 200)
  assert.ok(out.data.answer.includes('First Flour'))
  assert.ok(!out.data.answer.includes('Other Confidential Product'))
  const boot = (await api(base, 'GET', '/api/bootstrap', { token: second.token })).data
  assert.equal((await post({ message: 'Low stock', branchId: boot.branches[0].id }, first.token)).status, 404)
  assert.equal((await post({ message: 'Sales today', businessId: second.business.id }, first.token)).status, 400)
  assert.equal((await post({ message: 'Sales today', role: 'owner' }, first.token)).status, 400)
})
