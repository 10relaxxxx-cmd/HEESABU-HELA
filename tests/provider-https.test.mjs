import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createProviderFetch } from '../server/provider-https.js'

function fakeRequest(status, body, check = () => {}) {
  return (url, options, callback) => {
    check(url, options)
    const req = new EventEmitter()
    req.destroy = () => {}
    req.end = () => {
      const res = new EventEmitter()
      res.statusCode = status
      res.destroy = () => {}
      callback(res)
      res.emit('data', Buffer.from(body))
      res.emit('end')
    }
    return req
  }
}

test('Groq and Resend use native TLS and parse JSON', async () => {
  for (const host of ['api.groq.com', 'api.resend.com']) {
    const fetch = createProviderFetch({ request: fakeRequest(200, '{"id":"ok"}', (url, options) => {
      assert.equal(url.hostname, host)
      assert.equal(options.rejectUnauthorized, true)
      assert.equal(options.headers['Content-Length'], 2)
    }) })
    const response = await fetch('https://' + host + '/test', { method: 'POST', body: '{}' })
    assert.equal(response.ok, true)
    assert.deepEqual(await response.json(), { id: 'ok' })
  }
})
test('redirect rejected, HTTP rejected, non-2xx reported', async () => {
  const fetch = createProviderFetch({ request: fakeRequest(302, '{}') })
  await assert.rejects(fetch('https://api.groq.com/x'), /redirect refused/)
  await assert.rejects(fetch('http://api.groq.com/x'), /Invalid provider/)
  const response = await createProviderFetch({ request: fakeRequest(429, '{}') })('https://api.resend.com/x')
  assert.equal(response.ok, false)
  assert.equal(response.status, 429)
})
test('non-target provider keeps existing fetch and cancellation is honored', async () => {
  const fetch = createProviderFetch({ fallback: async () => 'fallback' })
  assert.equal(await fetch('https://api.openai.com/x'), 'fallback')
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetch('https://api.groq.com/x', { signal: controller.signal }))
})
test('oversized provider body rejected', async () => {
  const fetch = createProviderFetch({ request: fakeRequest(200, 'x'.repeat(2 * 1024 * 1024 + 1)) })
  await assert.rejects(fetch('https://api.groq.com/x'), /size limit/)
})
